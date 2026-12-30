import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  checkTeamManagementAccess,
  lockTeamSsoProof,
  type Principal,
  TeamManagementError,
} from '@hourmere/auth'
import type { Database, Db } from '@hourmere/db'
import { auditActor, writeAuditEvent } from '@hourmere/db/audit'
import {
  advanceBookingDomain,
  BookingDomainConflict,
  createBookingDomain,
  rotateBookingDomain,
} from '@hourmere/db/booking-domains'
import { EntitlementDenied, EntitlementUnavailable } from '@hourmere/db/entitlements'
import { checkTeamWriteDeadline } from '@hourmere/db/team-write'
import { DomainError } from '@hourmere/scheduling'
import type { Selectable, Transaction } from 'kysely'
import { bookingDomainName, txtPrefix } from './booking-domain-name.ts'
import { type CustomDomainPolicy, resolveCustomDomainGrant } from './custom-domain-policy.ts'
import type { SsoCapabilities } from './sso.ts'
import { organizationContextWriteLock } from './team-management.ts'

type Claim = Selectable<Database['booking_domains']>
type Version = { id: string; expectedRevision: number }
type Manager = Extract<Principal, { kind: 'session' }>
type Trx = Transaction<Database>
export interface BookingDomainDeps {
  db: Db
  publicUrl: string
  customDomains: CustomDomainPolicy | undefined
  capabilities: SsoCapabilities
}

/** Hash the complete DNS value with an unambiguous, purpose-specific binding. */
export function bookingDomainDigest(
  publicUrl: string,
  organizationId: string,
  name: string,
  generation: string,
  txtValue: string,
) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'hourmere-booking',
        new URL(publicUrl).origin,
        organizationId,
        name,
        generation,
        txtValue,
      ]),
    )
    .digest('hex')
}

const denied = () => new DomainError('forbidden', 'team_management_access_denied')
const requireProof = (): never => {
  throw new DomainError('forbidden', 'sso_required')
}

/** Bind even status reads to the live manager and space. The organization lock
 * fences policy changes, first claims, and two tabs acting on the same revision. */
export async function manageBookingDomain<T>(
  deps: BookingDomainDeps,
  principal: Principal,
  organizationId: string,
  expected: string | undefined,
  operation: (trx: Trx, policy: CustomDomainPolicy, actor: Manager) => Promise<T>,
) {
  const { db, customDomains, capabilities } = deps
  if (!customDomains) throw new DomainError('not_found', 'not_found')
  if (principal.kind !== 'session' || organizationId !== principal.organization.id) throw denied()
  try {
    return await db.transaction().execute(async (trx) => {
      await organizationContextWriteLock(principal)(trx)
      const manager = await checkTeamManagementAccess(trx, principal, organizationId, true, {
        expectedOrganizationId: expected ?? organizationId,
        allowPersonal: true,
      })
      const personal = await trx
        .selectFrom('personal_organizations')
        .select('user_id')
        .where('organization_id', '=', organizationId)
        .executeTakeFirst()
      if (personal && (manager.role !== 'owner' || personal.user_id !== manager.userId))
        throw denied()
      const deadline = personal
        ? undefined
        : await lockTeamSsoProof(
            { capabilities },
            trx,
            { userId: manager.userId, sessionId: principal.sessionId },
            organizationId,
            requireProof,
            { organizationLocked: true },
          )
      const result = await operation(trx, customDomains, principal)
      await checkTeamWriteDeadline(trx, deadline, requireProof)
      return result
    })
  } catch (error) {
    if (error instanceof BookingDomainConflict)
      throw new DomainError('conflict', 'booking_domain_conflict')
    if (error instanceof TeamManagementError) {
      if (error.code === 'organization_context_changed')
        throw new DomainError('conflict', error.code)
      throw denied()
    }
    if (error instanceof DomainError || error instanceof EntitlementDenied) throw error
    // Database diagnostics can include a complete claim row. Never log proofs or names.
    throw new EntitlementUnavailable()
  }
}

function currentClaim(trx: Trx, organizationId: string) {
  return trx
    .selectFrom('booking_domains')
    .selectAll()
    .where('organization_id', '=', organizationId)
    .where('state', '!=', 'retiring')
    .executeTakeFirst()
}

function status(row: Claim, policy: CustomDomainPolicy) {
  return {
    id: row.id,
    revision: row.revision,
    name: row.name,
    state: row.state,
    txtName: txtPrefix + row.name,
    cnameTarget: policy.target,
    challengeExpiresAt: (row.staged_expires_at ?? row.challenge_expires_at)?.toISOString() ?? null,
    generationExpiresAt: row.generation_expires_at?.toISOString() ?? null,
    proofExpiresAt: row.proof_expires_at?.toISOString() ?? null,
    lastCheckOutcome: row.last_check_outcome,
    lastCheckedAt: row.last_checked_at?.toISOString() ?? null,
    nextCheckAt: row.next_check_at.toISOString(),
    tlsNotAfter: row.tls_not_after?.toISOString() ?? null,
  }
}

export async function bookingDomainStatus(trx: Trx, policy: CustomDomainPolicy, actor: Manager) {
  const { id } = actor.organization
  const allowed = await resolveCustomDomainGrant(trx, policy, id)
  const claim = await currentClaim(trx, id)
  return { allowed, domain: claim ? status(claim, policy) : null }
}

function matchVersion(claim: Claim | undefined, input: Version) {
  if (!claim || claim.id !== input.id || claim.revision !== input.expectedRevision)
    throw new BookingDomainConflict()
  return {
    id: claim.id,
    revision: claim.revision,
    generation: claim.generation,
    name: claim.name,
    state: claim.state,
  }
}

export async function issueBookingChallenge(
  trx: Trx,
  policy: CustomDomainPolicy,
  actor: Manager,
  publicUrl: string,
  input: { name: string; expectedRevision: 0 } | Version,
) {
  const organizationId = actor.organization.id
  if (!(await resolveCustomDomainGrant(trx, policy, organizationId)))
    throw new EntitlementDenied('domain.custom')
  const current = await currentClaim(trx, organizationId)
  if ('name' in input && current) throw new BookingDomainConflict()
  const request = 'id' in input ? matchVersion(current, input) : input
  const name = bookingDomainName(request.name, policy.reservedZones)
  if (!name) throw new DomainError('invalid', 'invalid_booking_domain')
  if (policy.heldNames.includes(name)) throw new BookingDomainConflict()
  // Pending attempts may coexist. Only verification can win the unique name,
  // but do not issue another proof for a name already held or in quarantine.
  if (!current || current.state === 'pending') {
    const held = await trx
      .selectFrom('booking_domains')
      .select('id')
      .where('name', '=', name)
      .where('state', '!=', 'pending')
      .executeTakeFirst()
    if (held) throw new BookingDomainConflict()
  }
  // A rejected write rolls back the charge with the claim and audit event.
  if (!(await policy.consumeChallenge(trx, organizationId))) return null
  const generation = randomUUID()
  const txtValue = `hourmere-booking=${randomBytes(32).toString('base64url')}`
  const challenge = {
    generation,
    challengeDigest: bookingDomainDigest(publicUrl, organizationId, name, generation, txtValue),
  }
  const claim =
    'id' in request
      ? await rotateBookingDomain(trx, { organizationId, ...request }, challenge)
      : await createBookingDomain(trx, { organizationId, name, ...challenge })
  await writeAuditEvent(trx, {
    organizationId,
    ...auditActor(actor),
    action: !current
      ? 'booking_domain.claimed'
      : claim.staged_generation
        ? 'booking_domain.rotation_staged'
        : 'booking_domain.rotated',
    targetType: 'booking_domain_generation',
    targetId: `${claim.id}:${generation}`,
  })
  return { domain: status(claim, policy), txtValue }
}

export async function disconnectBookingDomain(trx: Trx, actor: Manager, input: Version) {
  const organizationId = actor.organization.id
  const claim = await currentClaim(trx, organizationId)
  const version = matchVersion(claim, input)
  const pending = version.state === 'pending'
  await advanceBookingDomain(
    trx,
    { organizationId, ...version },
    { type: pending ? 'release' : 'retire' },
  )
  await writeAuditEvent(trx, {
    organizationId,
    ...auditActor(actor),
    action: pending ? 'booking_domain.disconnected' : 'booking_domain.retired',
    targetType: 'booking_domain_generation',
    targetId: `${version.id}:${version.generation}`,
  })
}
