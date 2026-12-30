import { AsyncLocalStorage } from 'node:async_hooks'
import { sql } from 'kysely'
import type { Db } from './index.ts'
import {
  isSsoAuditAction,
  isSsoSecurityFailureAction,
  redactSsoSecurityFailure,
  SSO_AUDIT_LIMITS,
  SSO_AUDIT_TARGET_ID,
  type SsoAuditDetails,
  type SsoChangeAction,
  type SsoSecurityFailureInput,
  ssoAuditDetailsProblem,
} from './sso-audit.ts'
import { inTransactionCallback } from './transaction-context.ts'

export type {
  SsoAuditAction,
  SsoAuditDetails,
  SsoAuditMethod,
  SsoAuditReason,
  SsoChangeAction,
  SsoSecurityFailureAction,
} from './sso-audit.ts'

/** Stable names. Detail keys are explicitly allow-listed per action. */
export const auditDetails = {
  'membership.invited': [],
  'membership.accepted': [],
  'membership.removed': [],
  'membership.left': [],
  'membership.role_changed': ['oldRole', 'newRole'],
  'organization.ownership_transfer_offered': ['targetMembershipId'],
  'organization.ownership_transfer_revoked': [],
  'organization.ownership_transfer_expired': [],
  'organization.ownership_transfer_invalidated': [],
  'organization.ownership_transferred': [],
  'organization.updated': ['oldSlug', 'newSlug', 'nameChanged'],
  'organization.created': [],
  'organization.embed_origins_updated': [],
  'booking_domain.claimed': [],
  'booking_domain.rotated': [],
  'booking_domain.rotation_staged': [],
  'booking_domain.disconnected': [],
  'booking_domain.retired': [],
  'booking_domain.grant_lost': [],
  'booking_domain.held': [],
  'organization.branding_updated': ['logo', 'primaryColor'],
  'membership.invitation_cancelled': [],
  'membership.invitation_rejected': [],
  'api_key.created': ['scope'],
  'api_key.updated': [],
  'api_key.rotated': ['scope'],
  'api_key.revoked': [],
  'api_key.reenabled': [],
  'scim_token.created': [],
  'scim_token.rotated': [],
  'scim_token.revoked': [],
  'scim_connection.sso_binding_changed': [],
  'scim_user.created': [],
  'scim_user.claimed': [],
  'scim_user.claim_renewed': [],
  'scim_user.updated': ['operations'],
  'scim_user.deactivated': [],
  'scim_user.reactivated': [],
  'scim_user.retired': [],
  'scim_user.credentials_revoked': [],
  'scim_group.created': [],
  'scim_group.updated': [],
  'scim_group.deleted': [],
  'scim_membership.added': [],
  'scim_membership.removed': [],
  'scim_membership.suspended': [],
  'scim_membership.reactivated': [],
  'scim_membership.credentials_revoked': [],
  'scim_mapping.linked': [],
  'scim_mapping.unlinked': [],
  'scim_mapping.suspended': [],
  'webhook.created': ['events'],
  'webhook.updated': ['events'],
  'webhook.deleted': ['events'],
  'webhook.secret_rotated': ['events'],
  'webhook.secret_grace_started': [],
  'webhook.secret_grace_ended': [],
  'webhook.paused': ['events'],
  'webhook.resumed': ['events'],
  'slack_destination.created': ['events'],
  'slack_destination.updated': ['events'],
  'slack_destination.deleted': ['events'],
  'slack_destination.paused': ['events'],
  'slack_destination.resumed': ['events'],
  'slack_destination.tested': ['events'],
  'oauth.client_registered': [],
  'oauth.consent_granted': [],
  'oauth.token_revoked': ['familySize'],
  'session.revoked': [],
  'sign_in_method.added': [],
  'sign_in_method.removed': [],
  'booking_domain.activated': [],
  'booking_domain.tls_checked': [],
  'booking_domain.tls_failed': [],
  'booking.created': [],
  'booking.rescheduled': [],
  'booking.cancelled': [],
  'booking.bulk_cancellation_admitted': ['selectedCount'],
  'booking.bulk_cancellation_completed': ['counts'],
  'booking.handoff_run_started': [],
  'booking.handoff_run_paused': [],
  'booking.handoff_run_resumed': [],
  'booking.handoff_run_stopped': [],
  'booking.handoff_run_completed': [],
  'booking.handoff_run_failed': [],
  'booking.reschedule_requested': [],
  'booking.attendee_no_show_changed': ['attendeeId', 'noShow'],
  'booking_domain.verified': [],
  'booking_domain.promoted': [],
  'booking_domain.challenge_expired': [],
  'booking_domain.rotation_expired': [],
  'booking_domain.dns_removed': [],
  'booking_domain.lease_expired': [],
  'booking_domain.tls_expired': [],
  'event_type.created': [],
  'event_type.updated': [],
  'event_type.deleted': [],
  'event_type.notifications_updated': [],
  'event_type.waitlist_updated': [],
  'event_type.round_robin_activated': [],
  'workflow.created': ['revision', 'trigger'],
  'workflow.updated': ['revision', 'trigger'],
  'workflow.enabled': ['revision', 'trigger'],
  'workflow.disabled': ['revision', 'trigger'],
  'workflow.deleted': ['revision'],
  'workflow.previewed': ['trigger', 'reason'],
  'workflow.run_scheduled': ['revision', 'trigger'],
  'workflow.run_cancelled': ['revision', 'trigger'],
  'workflow.run_skipped': ['revision', 'trigger', 'reason'],
  'workflow.email_attempted': ['revision', 'trigger'],
  'workflow.email_sent': ['revision', 'trigger'],
  'workflow.email_rejected': ['revision', 'trigger'],
  'workflow.email_delivery_unknown': ['revision', 'trigger'],
  'workflow.webhook_queued': ['revision', 'trigger'],
  'workflow.webhook_completed': ['revision', 'trigger'],
  'workflow.webhook_failed': ['revision', 'trigger', 'reason'],
  'audit_log.retention_updated': [],
  'custom_role.created': ['roleId', 'newRevision', 'policyEpoch', 'masterEpoch', 'outcome'],
  'custom_role.revised': [
    'roleId',
    'oldRevision',
    'newRevision',
    'policyEpoch',
    'masterEpoch',
    'outcome',
  ],
  'custom_role.archived': ['roleId', 'oldRevision', 'policyEpoch', 'masterEpoch', 'outcome'],
  'membership.custom_role_assigned': [
    'roleId',
    'oldRoleId',
    'oldRevision',
    'newRevision',
    'policyEpoch',
    'masterEpoch',
    'outcome',
    'personalDataPermissionIds',
  ],
  'membership.custom_role_cleared': [
    'roleId',
    'oldRevision',
    'policyEpoch',
    'masterEpoch',
    'outcome',
    'personalDataPermissionIds',
  ],
  'team.custom_roles_enabled': ['oldPolicyEpoch', 'newPolicyEpoch', 'masterEpoch', 'outcome'],
  'team.custom_roles_disabled': ['oldPolicyEpoch', 'newPolicyEpoch', 'masterEpoch', 'outcome'],
} as const
export type AuditAction = keyof typeof auditDetails
export interface AuditActor {
  type:
    | 'user'
    | 'api_key'
    | 'oauth_client'
    | 'system'
    | 'anonymous'
    | 'external_api_key'
    | 'external_oauth_client'
    | 'external_user'
    /** A SCIM provisioning token (its ID); the credential is then `none`. */
    | 'scim_token'
    /** A SCIM provisioning connection (its ID); the credential is then `none`. */
    | 'scim_connection'
  id?: string
}
export interface AuditCredential {
  type: 'session' | 'api_key' | 'oauth' | 'none'
  id?: string
  scope?: string
  clientId?: string
  grantId?: string
}
export interface AuditEvent {
  organizationId: string | null
  actor: AuditActor
  credential: AuditCredential
  action: AuditAction
  targetType: string
  targetId: string
  details?: Record<string, unknown>
  requestId?: string | null | undefined
}
export type AuditPrincipal = { user: { id: string } } & (
  | { kind: 'session'; sessionId: string }
  | { kind: 'api_key'; apiKeyId: string; apiKeyScope: string }
  | { kind: 'oauth'; oauthConsentId: string; clientId: string }
)
export function auditActor(principal: AuditPrincipal): Pick<AuditEvent, 'actor' | 'credential'> {
  if (principal.kind === 'api_key')
    return {
      actor: { type: 'api_key', id: principal.apiKeyId },
      credential: { type: 'api_key', id: principal.apiKeyId, scope: principal.apiKeyScope },
    }
  if (principal.kind === 'oauth')
    return {
      actor: { type: 'user', id: principal.user.id },
      credential: {
        type: 'oauth',
        clientId: principal.clientId,
        grantId: principal.oauthConsentId,
      },
    }
  return {
    actor: { type: 'user', id: principal.user.id },
    credential: { type: 'session', id: principal.sessionId },
  }
}

const requestContext = new AsyncLocalStorage<string>()
export function withAuditRequest<T>(requestId: string, fn: () => T): T {
  return requestContext.run(requestId, fn)
}

const bulkOutcomeCodes = [
  'pending',
  'cancelled',
  'already_cancelled',
  'booking_started',
  'booking_not_supported',
  'booking_unavailable',
  'booking_host_departed',
  'authorization_lost',
  'processing_failed',
] as const

function bulkAuditDetails(action: AuditAction, details: Record<string, unknown>) {
  const validCount = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 25
  const refused = () => new Error('Audit detail values are not allow-listed for this action')
  if (action === 'booking.bulk_cancellation_admitted') {
    const selectedCount = details.selectedCount
    if (!validCount(selectedCount) || selectedCount === 0) throw refused()
    return { selectedCount }
  }
  if (action === 'booking.bulk_cancellation_completed') {
    const counts = plainCopy(details.counts)
    if (
      !counts ||
      typeof counts !== 'object' ||
      Array.isArray(counts) ||
      Object.keys(counts).length !== bulkOutcomeCodes.length
    )
      throw refused()
    const entries = bulkOutcomeCodes.map(
      (code) => [code, (counts as Record<string, unknown>)[code]] as const,
    )
    let total = 0
    for (const [code, count] of entries) {
      if (!validCount(count) || (code === 'pending' && count !== 0)) throw refused()
      total += count
    }
    if (!validCount(total) || total === 0) throw refused()
    return { counts: Object.fromEntries(entries) }
  }
  return details
}

/** One INSERT, using the caller's transaction. Never swallow audit failures. */
export async function writeAuditEvent(trx: Db, event: AuditEvent): Promise<void> {
  if (!trx.isTransaction) throw new Error('Audit writes require a transaction')
  const allowed: readonly string[] | undefined = auditDetails[event.action]
  const details = event.details ?? {}
  if (!allowed || Object.keys(details).some((key) => !allowed.includes(key))) {
    throw new Error('Audit details are not allow-listed for this action')
  }
  await insertAuditEvent(trx, event, bulkAuditDetails(event.action, details))
}

async function insertAuditEvent(
  trx: Db,
  event: Omit<AuditEvent, 'action'> & { action: string },
  details: Record<string, unknown>,
): Promise<void> {
  await sql`INSERT INTO audit_events
    (organization_id, actor_type, actor_id, credential_type, credential_id, credential_scope,
     oauth_client_id, oauth_grant_id, action, target_type, target_id, details, request_id)
    VALUES (${event.organizationId}, ${event.actor.type}, ${event.actor.id ?? null},
      ${event.credential.type}, ${event.credential.id ?? null}, ${event.credential.scope ?? null},
      ${event.credential.clientId ?? null}, ${event.credential.grantId ?? null}, ${event.action},
      ${event.targetType}, ${event.targetId}, ${JSON.stringify(details)}::jsonb, ${event.requestId ?? requestContext.getStore() ?? null})`.execute(
    trx,
  )
}

/** An SSO change event; `details` holds only the action's allow-listed keys (sso-audit.ts). */
export interface SsoAuditEvent<A extends SsoChangeAction = SsoChangeAction>
  extends Omit<AuditEvent, 'action' | 'details'> {
  action: A
  details: SsoAuditDetails<A>
}

const STORED_ID = SSO_AUDIT_TARGET_ID
const SERVICE_NAME = /^[a-z][a-z0-9-]{0,63}$/
const TYPE_NAME = /^[a-z][a-z_]{0,79}$/
const isStoredId = (value: unknown) => typeof value === 'string' && STORED_ID.test(value)
/** Actor IDs are stored IDs or service names, never an IdP subject or an address. */
function ssoActorAllowed(actor: AuditActor): boolean {
  switch (actor.type) {
    case 'user':
    case 'api_key':
    case 'scim_token':
    case 'oauth_client':
      return isStoredId(actor.id)
    case 'system':
      return typeof actor.id === 'string' && SERVICE_NAME.test(actor.id)
    default:
      return true
  }
}

const ssoCredentialIdAllowed = (credential: AuditCredential) =>
  credential.id === undefined ||
  ((credential.type === 'session' || credential.type === 'api_key') && isStoredId(credential.id))
/** Own enumerable keys only, read once: what is checked is exactly what is written. */
const plainCopy = (value: unknown): unknown =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(
        Object.keys(value).map((key) => [key, (value as Record<string, unknown>)[key]]),
      )
    : value

/**
 * Records an SSO change in the transaction that makes it, so the two commit or roll back
 * together. Keys outside the action's allow-list, missing keys and unsafe values are refused
 * before the INSERT; the database checks the details again. The target is a stored ID with a
 * type name. System actors use service names. Actor IDs and supplied session and API-key
 * credential IDs have stored-ID shapes.
 * Security failures go through `writeSsoSecurityFailure`.
 */
export async function writeSsoAuditEvent<A extends SsoChangeAction>(
  trx: Db,
  event: SsoAuditEvent<A>,
): Promise<void> {
  if (!trx.isTransaction) throw new Error('Audit writes require a transaction')
  if (!isSsoAuditAction(event.action) || isSsoSecurityFailureAction(event.action))
    throw new Error('Audit details are not allow-listed for this action')
  const actor = { ...event.actor }
  const credential = { ...event.credential }
  if (
    typeof event.targetId !== 'string' ||
    !STORED_ID.test(event.targetId) ||
    typeof event.targetType !== 'string' ||
    !TYPE_NAME.test(event.targetType) ||
    !ssoActorAllowed(actor)
  )
    throw new Error('SSO audit targets and actors are stored IDs')
  if (!ssoCredentialIdAllowed(credential))
    throw new Error('SSO audit credential IDs are stored IDs')
  const details = plainCopy(event.details)
  const problem = ssoAuditDetailsProblem(event.action, details)
  if (problem === 'keys') throw new Error('Audit details are not allow-listed for this action')
  if (problem === 'values') throw new Error('SSO audit detail values are not allowed')
  await insertAuditEvent(trx, { ...event, actor, credential }, details as Record<string, unknown>)
}

/** An SSO security failure: who failed against which provider, never what they presented. */
export interface SsoSecurityFailure extends SsoSecurityFailureInput {
  /** The loaded provider's team. */
  organizationId: string
  /** Anonymous, an external user, or the signed-in user (by stored ID) whose attempt failed. */
  actor: AuditActor
  /** None, or the signed-in user's session. */
  credential: AuditCredential
  requestId?: string | null | undefined
}
const failureFields = new Set([
  'organizationId',
  'actor',
  'credential',
  'requestId',
  'action',
  'method',
  'providerId',
  'revision',
  'reason',
  'correlationId',
])
const failureIdentityAllowed = ({ actor, credential }: SsoSecurityFailure) =>
  (['anonymous', 'external_user', 'user'] as unknown[]).includes(actor?.type) &&
  ssoActorAllowed(actor) &&
  (credential?.type === 'none' ||
    (credential?.type === 'session' && actor.type === 'user' && ssoCredentialIdAllowed(credential)))

/** The advisory-lock scope that serializes one provider's failures of one source. */
export const ssoSecurityFailureScope = (
  failure: Pick<SsoSecurityFailure, 'organizationId' | 'providerId' | 'action'>,
) =>
  `hourmere.sso-security-failure:${failure.organizationId.toLowerCase()}:${failure.providerId}:${failure.action}`

// Aggregate by action only. The number of counters and log volume are independent of the
// number of providers and requests, and the report carries no request or tenant identifiers.
const droppedFailures = new Map<SsoSecurityFailure['action'], number>()
function countDroppedFailure(action: SsoSecurityFailure['action']): false {
  if (droppedFailures.size === 0) {
    setTimeout(() => {
      console.warn(
        JSON.stringify({
          event: 'sso.security_failures_dropped',
          counts: Object.fromEntries(droppedFailures),
        }),
      )
      droppedFailures.clear()
    }, SSO_AUDIT_LIMITS.ssoSecurityFailureDropReportWindow * 1000).unref()
  }
  droppedFailures.set(action, (droppedFailures.get(action) ?? 0) + 1)
  return false
}

/**
 * Records a security failure, which has no business transaction, in a short transaction of its
 * own. Call it once the request's own transaction has settled (for example after it rolled
 * back). Passing the outer db from inside a transaction callback is also invalid: the writer
 * takes its own pool connection. The primary `createDb` handle tracks its callback transactions
 * so this mistake fails before acquiring a connection. The target, team and protocol come
 * from the loaded provider and are rechecked under a row lock before insert. Details are
 * redacted (`redactSsoSecurityFailure`).
 *
 * At most `ssoSecurityFailureEvents` failures are recorded per provider and source (the failure
 * action) within `ssoSecurityFailureWindow` seconds; the rest are dropped so that failed attempts
 * cannot flood the journal. A dropped failure is answered from an unlocked count without a
 * transaction or lock; one below the bound is counted again under a transaction-level advisory
 * lock per provider and source before it is inserted. Returns whether the failure was recorded.
 * Each process reports the counts of dropped failures by action in its logs.
 */
export async function writeSsoSecurityFailure(
  db: Db,
  failure: SsoSecurityFailure,
): Promise<boolean> {
  if (db.isTransaction || inTransactionCallback())
    throw new Error('SSO security failures are written in a transaction of their own')
  if (
    !isSsoSecurityFailureAction(failure.action) ||
    Object.keys(failure).some((key) => !failureFields.has(key))
  )
    throw new Error('Audit details are not allow-listed for this action')
  const organizationId =
    typeof failure.organizationId === 'string' ? failure.organizationId.toLowerCase() : ''
  if (!STORED_ID.test(organizationId) || !failureIdentityAllowed(failure))
    throw new Error('SSO audit targets and actors are stored IDs')
  const details = redactSsoSecurityFailure(failure)
  if (ssoAuditDetailsProblem(failure.action, details) !== null)
    throw new Error('SSO audit detail values are not allowed')
  const { ssoSecurityFailureEvents: limit, ssoSecurityFailureWindow: window } = SSO_AUDIT_LIMITS
  const recent = async (executor: Db) =>
    (
      await sql<{ n: number }>`SELECT count(*)::int AS n FROM (
        SELECT 1 FROM audit_events
        WHERE organization_id = ${organizationId} AND action = ${failure.action}
          AND target_type = 'sso_provider' AND target_id = ${failure.providerId}
          AND occurred_at > clock_timestamp() - ${window} * interval '1 second'
        LIMIT ${limit}) recent`.execute(executor)
    ).rows[0]?.n ?? 0
  // A stale count can only be low, so this never drops a failure the bound admits.
  if ((await recent(db)) >= limit) return countDroppedFailure(failure.action)
  return db
    .transaction()
    .setIsolationLevel('read committed')
    .execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${ssoSecurityFailureScope({ ...failure, organizationId })}, 0))`.execute(
        trx,
      )
      if ((await recent(trx)) >= limit) return countDroppedFailure(failure.action)
      const provider = await trx
        .selectFrom('sso_providers')
        .select('id')
        .where('id', '=', failure.providerId)
        .where('organization_id', '=', organizationId)
        .where('protocol', '=', failure.method)
        .forKeyShare()
        .executeTakeFirst()
      if (!provider) return false
      await insertAuditEvent(
        trx,
        { ...failure, organizationId, targetType: 'sso_provider', targetId: failure.providerId },
        details,
      )
      return true
    })
}
