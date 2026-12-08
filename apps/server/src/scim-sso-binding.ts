import {
  checkTeamManagementAccess,
  type Principal,
  type SignupPolicy,
  TeamManagementError,
} from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { auditActor, writeAuditEvent } from '@hourmere/db/audit'
import { checkTeamWriteDeadline } from '@hourmere/db/team-write'
import { DomainError } from '@hourmere/scheduling'
import { HTTPException } from 'hono/http-exception'
import { sql } from 'kysely'
import { z } from 'zod'
import { listScimClaimStatus } from './scim-claim-status.ts'
import { requireSsoEnabled, scimClaimProtocolReleased, scimClaimProtocols } from './sso.ts'
import { type FreshProofDeps, runWithFreshProof } from './sso-fresh-proof.ts'
import { EXPECTED_ORGANIZATION_HEADER, organizationContextWriteLock } from './team-management.ts'

const bindingInput = z.strictObject({
  providerId: z.uuid().nullable(),
  expectedRevision: z.int().positive().max(2_147_483_647),
})
export const SetScimSsoBindingInput = bindingInput.extend({ proofAttemptId: z.uuid().optional() })
const denied = () => new DomainError('forbidden', 'team_management_access_denied')
type Browser = Extract<Principal, { kind: 'session' }>

export interface ScimSsoBindingDeps extends FreshProofDeps {
  signup?: SignupPolicy | undefined
}

export function scimProvisioningBrowser(
  principal: Principal,
  organizationId: string,
  headers: Headers,
): Browser {
  if (
    headers.has('authorization') ||
    principal.kind !== 'session' ||
    principal.organization.personal ||
    principal.organization.id.toLowerCase() !== organizationId.toLowerCase()
  )
    throw denied()
  return principal
}

export async function scimProvisioningManager(db: Db, principal: Browser, organizationId: string) {
  try {
    return await checkTeamManagementAccess(db, principal, organizationId, 'share', {
      expectedOrganizationId: organizationId,
      allowPersonal: false,
    })
  } catch (error) {
    if (error instanceof TeamManagementError) throw denied()
    throw error
  }
}

const bindingColumns = [
  'id as connectionId',
  'sso_provider_id as providerId',
  'sso_binding_revision as revision',
] as const

function bindingQuery(db: Db, organizationId: string) {
  return db
    .selectFrom('scim_connections')
    .select(bindingColumns)
    .where('organization_id', '=', organizationId)
}

export function journalScimSsoBindingChange(
  trx: Db,
  principal: Browser,
  organizationId: string,
  connectionId: string,
) {
  return writeAuditEvent(trx, {
    ...auditActor(principal),
    organizationId,
    action: 'scim_connection.sso_binding_changed',
    targetType: 'scim_connection',
    targetId: connectionId,
  })
}

export async function getScimSsoBinding(
  deps: ScimSsoBindingDeps,
  caller: Principal,
  organizationId: string,
  headers: Headers,
  cursor?: string,
) {
  const principal = scimProvisioningBrowser(caller, organizationId, headers)
  const expected = headers.get(EXPECTED_ORGANIZATION_HEADER)
  if (expected !== null && expected.toLowerCase() !== organizationId.toLowerCase()) throw denied()
  return deps.db.transaction().execute(async (trx) => {
    const manager = await scimProvisioningManager(trx, principal, organizationId)
    const binding = (await bindingQuery(trx, organizationId).executeTakeFirst()) ?? {
      connectionId: null,
      providerId: null,
      revision: null,
    }
    const protocols =
      deps.capabilities.scimResourcesEnabled === true ? scimClaimProtocols(deps.capabilities) : []
    const storedSamlBinding =
      protocols.length === 0 &&
      deps.capabilities.scimSamlClaimEnabled === true &&
      binding.providerId !== null &&
      (await trx
        .selectFrom('sso_providers')
        .select('id')
        .where('organization_id', '=', organizationId)
        .where('id', '=', binding.providerId)
        .where('protocol', '=', 'saml')
        .executeTakeFirst())
    if (protocols.length === 0 && !storedSamlBinding) return binding
    const claims = binding.connectionId
      ? await listScimClaimStatus(
          trx,
          { organizationId, connectionId: binding.connectionId, providerId: binding.providerId },
          cursor,
          { includeRenewalDetails: manager.role === 'owner', signup: deps.signup, protocols },
        )
      : { items: [], nextCursor: null, providerAvailable: false }
    return {
      ...binding,
      claims: {
        ...claims,
        ...(protocols.includes('saml') && { samlProviderSelection: true as const }),
      },
    }
  })
}

async function requireBindingProvider(deps: FreshProofDeps, db: Db, teamId: string, id: string) {
  const provider = await db
    .selectFrom('sso_providers')
    .select('protocol')
    .where('organization_id', '=', teamId)
    .where('id', '=', id)
    .where('enabled', '=', true)
    .where('retired_at', 'is', null)
    .executeTakeFirst()
  if (!provider) throw new DomainError('conflict', 'scim_sso_binding_provider_unavailable')
  requireSsoEnabled(deps.capabilities, provider.protocol === 'saml' ? 'saml' : 'oidc')
  if (!scimClaimProtocolReleased(deps.capabilities, provider.protocol))
    throw new DomainError('not_found', 'sso_disabled')

  // The background recheck can write the domain independently of the organization lock.
  const domain = await db
    .selectFrom('sso_provider_domains as pd')
    .innerJoin('sso_domains as d', (join) =>
      join.onRef('d.id', '=', 'pd.domain_id').onRef('d.organization_id', '=', 'pd.organization_id'),
    )
    .select(sql<string>`d.verification_expires_at::text`.as('deadline'))
    .where('pd.organization_id', '=', teamId)
    .where('pd.provider_id', '=', id)
    .where('d.retired_at', 'is', null)
    .where('d.verified_at', 'is not', null)
    .where('d.last_check_outcome', '=', 'positive')
    .where('d.verification_expires_at', '>', sql<Date>`clock_timestamp()`)
    .orderBy('d.verification_expires_at', 'desc')
    .orderBy('d.id')
    .limit(1)
    .forShare('d')
    .executeTakeFirst()
  if (!domain) throw new DomainError('conflict', 'sso_domain_unverified')
  return domain.deadline
}

export function setScimSsoBinding(
  deps: FreshProofDeps,
  caller: Principal,
  organizationId: string,
  headers: Headers,
  input: z.infer<typeof SetScimSsoBindingInput>,
) {
  const principal = scimProvisioningBrowser(caller, organizationId, headers)
  if (headers.get(EXPECTED_ORGANIZATION_HEADER)?.toLowerCase() !== organizationId.toLowerCase())
    throw denied()
  const providerId = input.providerId?.toLowerCase() ?? null
  let domainDeadline: string | undefined

  return runWithFreshProof(
    deps,
    {
      headers,
      userId: principal.user.id,
      sessionId: principal.sessionId,
      organizationId,
      operation: 'setScimSsoBinding',
      proofMode: providerId === null ? 'trust_reduction' : 'administration',
      input,
      schema: bindingInput,
    },
    {
      beforeLocks: organizationContextWriteLock(principal),
      authorize: async (trx) => {
        const manager = await scimProvisioningManager(trx, principal, organizationId)
        if (manager.role !== 'owner') throw denied()
        const binding = await bindingQuery(trx, organizationId).forUpdate().executeTakeFirst()
        if (!binding) throw new DomainError('not_found', 'scim_sso_binding_connection_not_found')
        if (binding.revision !== input.expectedRevision)
          throw new DomainError('conflict', 'scim_sso_binding_changed')
        if (providerId !== null)
          domainDeadline = await requireBindingProvider(deps, trx, organizationId, providerId)
      },
      mutate: async (trx) => {
        let binding = await bindingQuery(trx, organizationId).executeTakeFirstOrThrow()
        if (binding.providerId !== providerId) {
          binding = await trx
            .updateTable('scim_connections')
            .set({ sso_provider_id: providerId })
            .where('organization_id', '=', organizationId)
            .returning(bindingColumns)
            .executeTakeFirstOrThrow()
          await journalScimSsoBindingChange(trx, principal, organizationId, binding.connectionId)
        }
        await checkTeamWriteDeadline(trx, domainDeadline, () => {
          throw new DomainError('conflict', 'sso_domain_unverified')
        })
        return binding
      },
    },
  ).catch((error: unknown) => {
    if (error instanceof HTTPException && error.status === 403) throw denied()
    throw error
  })
}
