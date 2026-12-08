import { invitationLifetimeMs, type Principal, type SignupPolicy } from '@hourmere/auth'
import { auditActor, writeAuditEvent } from '@hourmere/db/audit'
import { checkTeamWriteDeadline } from '@hourmere/db/team-write'
import { DomainError } from '@hourmere/scheduling'
import { HTTPException } from 'hono/http-exception'
import { sql } from 'kysely'
import { z } from 'zod'
import { scimUnfinishedClaimsForMailbox } from './scim-claim-conflicts.ts'
import { scimProvisioningBrowser, scimProvisioningManager } from './scim-sso-binding.ts'
import { scimSignupAdmits } from './scim-user-write.ts'
import { requireSsoEnabled, ssoProtocolEnabled } from './sso.ts'
import { type FreshProofDeps, runWithFreshProof } from './sso-fresh-proof.ts'
import { databaseClock } from './sso-mailbox-proof.ts'
import { lockOidcLinkDomain, OidcLinkDomainUnverified } from './sso-oidc-link.ts'
import { EXPECTED_ORGANIZATION_HEADER, organizationContextWriteLock } from './team-management.ts'

const revision = z.int().positive().max(2_147_483_647)
const renewalInput = z.strictObject({
  predecessorClaimId: z.uuid(),
  expectedAdmissionRevision: revision,
  expectedBindingRevision: revision,
})
const proofInput = renewalInput.extend({ scimUserId: z.uuid() })
export const RenewScimClaimInput = renewalInput.extend({ proofAttemptId: z.uuid().optional() })

export interface ScimClaimRenewalDeps extends FreshProofDeps {
  /** The explicit enrollment switch is supplied by fixtures only. */
  explicitScimClaims?: boolean | undefined
  signup?: SignupPolicy | undefined
}

const unavailable = () => new DomainError('conflict', 'scim_claim_renewal_unavailable')
const denied = () => new DomainError('forbidden', 'team_management_access_denied')

export function scimClaimRenewalAvailability(deps: ScimClaimRenewalDeps) {
  if (deps.capabilities.scimResourcesEnabled !== true)
    return { error: 'scim_resources_disabled' } as const
  if (!ssoProtocolEnabled(deps.capabilities)) return { error: 'sso_disabled' } as const
  if (deps.explicitScimClaims !== true || !deps.signup)
    return { error: 'scim_claim_renewal_unavailable' } as const
  return { signup: deps.signup }
}

export function renewScimClaim(
  deps: ScimClaimRenewalDeps,
  caller: Principal,
  organizationId: string,
  scimUserId: string,
  headers: Headers,
  input: z.infer<typeof RenewScimClaimInput>,
) {
  const { signup, error } = scimClaimRenewalAvailability(deps)
  if (error) throw new DomainError('not_found', error)
  const principal = scimProvisioningBrowser(caller, organizationId, headers)
  if (headers.get(EXPECTED_ORGANIZATION_HEADER)?.toLowerCase() !== organizationId.toLowerCase())
    throw denied()

  let authorized:
    | {
        connectionId: string
        claimId: string
        mailbox: string
        expiry: string
        domainDeadline: string
      }
    | undefined

  return runWithFreshProof(
    deps,
    {
      headers,
      userId: principal.user.id,
      sessionId: principal.sessionId,
      organizationId,
      operation: 'renewScimClaim',
      proofMode: 'administration',
      input: { ...input, scimUserId },
      schema: proofInput,
    },
    {
      beforeLocks: organizationContextWriteLock(principal),
      authorize: async (trx) => {
        const manager = await scimProvisioningManager(trx, principal, organizationId)
        if (manager.role !== 'owner') throw denied()
        // Renewal takes the same organization lock as directory and binding writes.
        const connection = await trx
          .selectFrom('scim_connections')
          .select(['id', 'sso_provider_id', 'sso_binding_revision'])
          .where('organization_id', '=', organizationId)
          .forUpdate()
          .executeTakeFirst()
        if (!connection?.sso_provider_id) throw unavailable()
        const provider = await trx
          .selectFrom('sso_providers')
          .select(['id', 'protocol', 'enabled', 'retired_at'])
          .where('id', '=', connection.sso_provider_id)
          .where('organization_id', '=', organizationId)
          .forShare()
          .executeTakeFirst()
        if (!provider) throw unavailable()
        requireSsoEnabled(deps.capabilities, provider.protocol === 'saml' ? 'saml' : 'oidc')
        if (
          provider.protocol !== 'oidc' ||
          !provider.enabled ||
          provider.retired_at !== null ||
          connection.sso_binding_revision !== input.expectedBindingRevision
        )
          throw unavailable()

        const entry = await trx
          .selectFrom('scim_users')
          .select([
            'admission_revision',
            sql<string | null>`lower(btrim(work_email))`.as('mailbox'),
          ])
          .where('organization_id', '=', organizationId)
          .where('connection_id', '=', connection.id)
          .where('id', '=', scimUserId)
          .where('active', '=', true)
          .where('retired_at', 'is', null)
          .where('linked_user_id', 'is', null)
          .forUpdate()
          .executeTakeFirst()
        if (
          !entry?.mailbox ||
          entry.admission_revision !== input.expectedAdmissionRevision ||
          !scimSignupAdmits(signup, entry.mailbox)
        )
          throw unavailable()
        const claim = await trx
          .selectFrom('scim_user_claims')
          .select([
            'id',
            'purpose',
            'invitation_id',
            'completed_at',
            'invalidated_at',
            sql<string>`lower(btrim(work_email))`.as('mailbox'),
            sql<string>`expires_at::text`.as('expiry'),
          ])
          .where('organization_id', '=', organizationId)
          .where('connection_id', '=', connection.id)
          .where('scim_user_id', '=', scimUserId)
          .orderBy('created_at', 'desc')
          .orderBy('id', 'desc')
          .limit(1)
          .forUpdate()
          .executeTakeFirst()
        if (
          !claim ||
          claim.id !== input.predecessorClaimId.toLowerCase() ||
          claim.purpose !== 'sso_enrollment' ||
          claim.invitation_id !== null ||
          claim.completed_at !== null ||
          claim.invalidated_at !== null ||
          claim.mailbox !== entry.mailbox
        )
          throw unavailable()
        const domain = await lockOidcLinkDomain(
          trx,
          { organizationId, providerId: provider.id },
          entry.mailbox,
        )
        authorized = {
          connectionId: connection.id,
          claimId: claim.id,
          mailbox: entry.mailbox,
          expiry: claim.expiry,
          domainDeadline: domain.deadline,
        }
      },
      beforeProof: async (trx) => {
        if (!authorized) throw unavailable()
        const { connectionId, mailbox, expiry, domainDeadline } = authorized
        const now = await databaseClock(trx)
        if (
          Temporal.Instant.compare(now, expiry) < 0 ||
          Temporal.Instant.compare(now, domainDeadline) >= 0
        )
          throw unavailable()
        const competitor = await scimUnfinishedClaimsForMailbox(trx, {
          organizationId,
          connectionId,
          mailbox,
        })
          .select('claim.id')
          .where('claim.scim_user_id', '!=', scimUserId)
          .where('claim.expires_at', '>', sql<Date>`${now}::timestamptz`)
          .limit(1)
          .executeTakeFirst()
        if (competitor) throw unavailable()
        const block = await trx
          .selectFrom('scim_membership_blocks')
          .select('id')
          .where('organization_id', '=', organizationId)
          .where('identity_email', '=', mailbox)
          .where('cleared_at', 'is', null)
          .limit(1)
          .executeTakeFirst()
        if (block) throw unavailable()
        return undefined
      },
      mutate: async (trx) => {
        if (!authorized) throw unavailable()
        const { connectionId, claimId, mailbox, domainDeadline } = authorized
        const issuedAt = await databaseClock(trx)
        await trx
          .updateTable('scim_user_claims')
          .set({ invalidated_at: issuedAt })
          .where('id', '=', claimId)
          .execute()
        await trx
          .insertInto('scim_user_claims')
          .values({
            organization_id: organizationId,
            connection_id: connectionId,
            scim_user_id: scimUserId,
            invitation_id: null,
            work_email: mailbox,
            purpose: 'sso_enrollment',
            created_at: issuedAt,
            expires_at: sql<string>`${issuedAt}::timestamptz + make_interval(secs => ${invitationLifetimeMs / 1000}::double precision)`,
          })
          .execute()
        await writeAuditEvent(trx, {
          ...auditActor(principal),
          organizationId,
          action: 'scim_user.claim_renewed',
          targetType: 'scim_user',
          targetId: scimUserId,
        })
        await checkTeamWriteDeadline(trx, domainDeadline, () => {
          throw unavailable()
        })
      },
    },
  ).catch((error: unknown) => {
    if (error instanceof OidcLinkDomainUnverified) throw unavailable()
    if (error instanceof HTTPException && error.status === 403) throw denied()
    throw error
  })
}
