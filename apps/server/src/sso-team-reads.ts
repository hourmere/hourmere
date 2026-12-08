import {
  liveBrowserProofQuery,
  lockSsoDelegation,
  lockTeamSsoProof,
  memoizeTeamSsoAccess,
  type Principal,
  requireActiveApiKey,
  type TeamReadPolicy,
  type TeamSsoDeps,
  type TeamSsoSession,
} from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { DomainError } from '@hourmere/scheduling'
import type { SsoCapabilities } from './sso.ts'

export type { TeamReadPolicy } from '@hourmere/auth'
export interface TeamReadAccess {
  allowed: boolean
  suspended?: true
  /** A machine decision carries only the authorization result. Fetch policy fields on demand. */
  policy: TeamReadPolicy | null | undefined
  /** Only while every protocol's setting is off: the team has stored SSO state. */
  stored?: boolean
}
export type SsoTeamReadDeps = TeamSsoDeps & {
  capabilities: SsoCapabilities
  scimResourcesEnabled?: boolean
}

type Scope = Pick<Principal['organization'], 'id' | 'personal'>

function sessionIdentity(principal: Principal): TeamSsoSession | null {
  return principal.kind === 'session'
    ? { sessionId: principal.sessionId, userId: principal.user.id }
    : null
}

/** Shared by enforcement and the caller's own proof summary. */
export function liveBrowserProofs(
  principal: Extract<Principal, { kind: 'session' }>,
  organizationId: Parameters<typeof liveBrowserProofQuery>[1],
  trustGeneration: Parameters<typeof liveBrowserProofQuery>[2],
  capabilities: Parameters<typeof liveBrowserProofQuery>[3],
) {
  return liveBrowserProofQuery(
    { sessionId: principal.sessionId, userId: principal.user.id },
    organizationId,
    trustGeneration,
    capabilities,
  )
}

function missingProof(): never {
  throw new DomainError('forbidden', 'sso_required')
}

/** One decision per request, including when the handler also needs the policy. */
export function teamReadAccess(deps: SsoTeamReadDeps, principal: Principal) {
  const decision = memoizeTeamSsoAccess(deps, sessionIdentity(principal))
  let organizationId: string | undefined
  return (scope: Scope = principal.organization): Promise<TeamReadAccess> => {
    if (scope.personal) return Promise.resolve({ allowed: true, policy: null })
    if (organizationId !== undefined && organizationId !== scope.id)
      throw new Error('Team read enforcement received multiple target organizations')
    organizationId = scope.id
    if (
      principal.kind !== 'session' &&
      principal.ssoDelegationStatus !== undefined &&
      scope.id === principal.organization.id
    ) {
      const status = principal.ssoDelegationStatus
      return Promise.resolve({
        allowed: status !== 'required',
        policy: status === null ? null : undefined,
      })
    }
    return decision(scope.id)
  }
}

export type TeamReadCheck = ReturnType<typeof teamReadAccess>

export function requireTeamRead(access: TeamReadAccess): void {
  if (access.suspended) throw new DomainError('forbidden', 'team_management_access_denied')
  if (!access.allowed) missingProof()
}

export function teamWriteCheck(deps: SsoTeamReadDeps, principal: Principal, scimTeam: boolean) {
  const { organization, user } = principal
  const actor = { organizationId: organization.id, userId: user.id }
  return {
    organizationId: organization.id,
    identity: sessionIdentity(principal),
    expired: missingProof,
    lockProof: async (db: Db) => {
      if (principal.kind === 'api_key') {
        const deadline = await lockSsoDelegation(
          db,
          deps.capabilities,
          { ...actor, kind: 'api_key', credentialId: principal.apiKeyId },
          missingProof,
        )
        // Reactivation can clear the block, but an in-flight write still has to
        // present a credential that survived revocation under the same team lock.
        if (scimTeam) await requireActiveApiKey(db, principal, Date.now)
        return deadline
      }
      if (principal.kind === 'oauth' && principal.oauthGrantId) {
        const deadline = await lockSsoDelegation(
          db,
          deps.capabilities,
          { ...actor, kind: 'oauth_grant', credentialId: principal.oauthGrantId },
          missingProof,
        )
        if (scimTeam) {
          const grant = await db
            .selectFrom('mcp_oauth_grants')
            .select('id')
            .where('id', '=', principal.oauthGrantId)
            .where('organization_id', '=', organization.id)
            .where('user_id', '=', user.id)
            .where('client_id', '=', principal.clientId)
            .forKeyShare()
            .executeTakeFirst()
          if (!grant) missingProof()
        }
        return deadline
      }
      return lockTeamSsoProof(deps, db, sessionIdentity(principal), organization.id, missingProof)
    },
  }
}
