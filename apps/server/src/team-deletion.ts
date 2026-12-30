import {
  assertTeamOwnerRemains,
  freezeTeamAccess,
  hasOtherSsoRecoveryOwner,
  lockTeamSsoProof,
  MemberDepartureOwnerRequiredError,
  requireFixedRoleOwner,
  TeamManagementError,
  TeamMappingDetachRequiredError,
  teamRoles,
} from '@hourmere/auth'
import type { Database, DeletionRequests } from '@hourmere/db'
import { memberSuspended } from '@hourmere/db/scim-suspension'
import { checkTeamWriteDeadline } from '@hourmere/db/team-write'
import { cancelTeamDeletionBookings, DomainError } from '@hourmere/scheduling'
import { type Selectable, sql, type Transaction } from 'kysely'
import { z } from 'zod'
import { type AccountDeletionDeps, deletionStatus } from './account-deletion.ts'
import { digest } from './account-deletion-mail.ts'
import { createDeletionRequest, estimatedDeadlines, receipt } from './deletion-lifecycle.ts'
import {
  denyLockout,
  type LockoutCase,
  type LockoutDeps,
  prepareLockout,
} from './deletion-lockout.ts'
import { CANCEL_TEAM_DELETION, REQUEST_TEAM_DELETION } from './sso.ts'
import { type FreshProofDeps, runWithFreshProof } from './sso-fresh-proof.ts'
import { bindingCookieName, readBindingCookie } from './sso-mailbox-proof.ts'
import { enqueueTeamNotices, teamWarning } from './team-deletion-mail.ts'
import { unpublishTeam } from './team-deletion-unpublish.ts'
import { organizationContextWriteLock } from './team-management.ts'

type Tx = Transaction<Database>
type Request = Selectable<DeletionRequests>
export type TeamDeletionDeps = AccountDeletionDeps & FreshProofDeps
const denied = () => new DomainError('forbidden', 'team_deletion_denied')
const stale = () => new DomainError('conflict', 'deletion_preview_changed')
const ownership = () => new DomainError('conflict', 'deletion_owner_required')
const deny = (): never => {
  throw denied()
}
export const teamConfirmation = z.strictObject({
  organizationId: z.uuid().toLowerCase(),
  slug: z.string().min(1),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
})
export const teamRecovery = z.strictObject({ receipt: z.uuid().toLowerCase() })

async function actor(deps: TeamDeletionDeps, headers: Headers) {
  const session = await deps.readSession(headers)
  if (!session || session.impersonatedBy || headers.has('authorization')) throw denied()
  return { sessionId: session.id, userId: session.userId }
}
type Actor = Awaited<ReturnType<typeof actor>>

// The caller holds the actor and team locks. A new statement here observes
// departures, new barriers and recoveries that committed while we waited.
async function lockMembership(trx: Tx, organizationId: string, userId: string) {
  const team = await trx
    .selectFrom('auth.organization as o')
    .select(['o.id', 'o.name', 'o.slug'])
    .where('o.id', '=', organizationId)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('personal_organizations')
            .select('user_id')
            .whereRef('organization_id', '=', 'o.id'),
        ),
      ),
    )
    .executeTakeFirst()
  if (!team) throw denied()
  const members = await trx
    .selectFrom('auth.member as m')
    .innerJoin('auth.user as u', 'u.id', 'm.userId')
    .select(['m.id', 'm.userId', 'm.role', 'u.emailVerified'])
    .select((eb) => [
      memberSuspended(organizationId, eb.ref('m.userId')).as('suspended'),
      eb
        .selectFrom('team_member_authorizations')
        .select('generation')
        .whereRef('member_id', '=', 'm.id')
        .as('version'),
    ])
    .where('m.organizationId', '=', organizationId)
    .orderBy('m.id')
    .forUpdate('m')
    .execute()
  const member = members.find((m) => m.userId === userId)
  if (!member?.emailVerified || member.suspended || !teamRoles(member.role).includes('owner'))
    throw denied()
  const policy = await trx
    .selectFrom('sso_policies')
    .select(['require_sso', 'policy_revision', 'trust_generation'])
    .where('organization_id', '=', organizationId)
    .forUpdate()
    .executeTakeFirst()
  const requests = await trx
    .selectFrom('deletion_requests')
    .selectAll()
    .where('state', 'in', ['pending', 'purging'])
    .where((eb) =>
      eb.or([
        eb.and({ scope: 'organization', subject_id: organizationId }),
        eb.and([
          eb('scope', '=', 'account'),
          eb(
            'subject_id',
            'in',
            members.map((m) => m.userId),
          ),
        ]),
      ]),
    )
    .orderBy('scope')
    .orderBy('subject_id')
    .forUpdate()
    .execute()
  const request = requests.find((r) => r.scope === 'organization')
  const barrier = await trx
    .selectFrom('deletion_barriers')
    .select('generation')
    .where('scope', '=', 'organization')
    .where('subject_id', '=', organizationId)
    .executeTakeFirst()
  if (barrier?.generation !== request?.generation) throw denied()
  return { team, members, member, policy, request }
}
type State = Awaited<ReturnType<typeof lockMembership>>

async function lockState(trx: Tx, organizationId: string, identity: Actor) {
  const state = await lockMembership(trx, organizationId, identity.userId)
  const session = await trx
    .selectFrom('auth.session')
    .select(['activeOrganizationId', 'expiresAt'])
    .where('id', '=', identity.sessionId)
    .where('userId', '=', identity.userId)
    .forUpdate()
    .executeTakeFirst()
  if (!session) throw denied()
  await checkTeamWriteDeadline(trx, session.expiresAt.toISOString(), deny)
  return { ...state, session }
}
type BrowserState = Awaited<ReturnType<typeof lockState>>

async function activeOwner(deps: TeamDeletionDeps, trx: Tx, identity: Actor, state: BrowserState) {
  const { team, session, member } = state
  if (state.request || session.activeOrganizationId?.toLowerCase() !== team.id)
    throw new DomainError('conflict', 'organization_context_changed')
  if ((member.version ?? 1) > 1) {
    const user = await trx
      .selectFrom('auth.user')
      .select(['id', 'name', 'email'])
      .where('id', '=', identity.userId)
      .executeTakeFirstOrThrow()
    try {
      await requireFixedRoleOwner(
        trx,
        {
          kind: 'session',
          sessionId: identity.sessionId,
          user,
          organization: { ...team, personal: false },
        },
        team.id,
      )
    } catch (error) {
      if (error instanceof TeamManagementError) throw denied()
      throw error
    }
  }
  return lockTeamSsoProof(deps, trx, identity, team.id, deny, { organizationLocked: true })
}

async function impact(trx: Tx, secret: string, { team, members, policy, member }: State) {
  const id = team.id
  // Fingerprint identities as well as totals. A swap or a reschedule with the
  // same count must invalidate an approval. Return only counts to the browser.
  const {
    rows: [facts],
  } = await sql<{ at: Date; bookings: number; integrations: number; fingerprint: string }>`
    WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS at), affected AS (
      SELECT 'booking' AS kind,id::text AS id,concat_ws('/',start_at,status,source) AS version FROM bookings,instant
        WHERE organization_id=${id} AND (status='pending_payment' OR (status='confirmed' AND (start_at>at OR source='import')))
      UNION ALL SELECT 'hook',id::text,updated_at::text FROM webhooks WHERE organization_id=${id} AND is_active
      UNION ALL SELECT 'grant',id::text,'' FROM mcp_oauth_grants WHERE organization_id=${id}
      UNION ALL SELECT 'key',id::text,'' FROM auth.apikey WHERE auth.scim_api_key_organization_id(metadata)=${id}
      UNION ALL SELECT 'provider',id::text,revision::text FROM sso_providers WHERE organization_id=${id} AND retired_at IS NULL
      UNION ALL SELECT 'booking_domain',id::text,'' FROM booking_domains WHERE organization_id=${id} AND state<>'retiring'
      UNION ALL SELECT 'scim',id::text,'' FROM scim_provisioning_tokens WHERE organization_id=${id} AND revoked_at IS NULL
    )
    SELECT (SELECT at FROM instant) AS at,count(*) FILTER(WHERE kind='booking')::int AS bookings,
      count(*) FILTER(WHERE kind<>'booking')::int AS integrations,
      concat((SELECT generation FROM deletion_requests WHERE scope='organization' AND subject_id=${id} ORDER BY requested_at DESC,generation LIMIT 1),
        string_agg(concat_ws('/',kind,id,version),',' ORDER BY kind,id)) AS fingerprint FROM affected`.execute(
    trx,
  )
  if (!facts) throw denied()
  const estimated = estimatedDeadlines(facts.at)
  return {
    organizationId: id,
    slug: team.slug,
    revision: digest(secret, 'team-preview', team, member.id, members, policy, facts.fingerprint),
    members: members.length,
    bookings: facts.bookings,
    integrations: facts.integrations,
    estimated,
    exportPath: '/api/v1/bookings/export.csv',
    warning: { en: teamWarning(false, estimated), 'zh-CN': teamWarning(true, estimated) },
  }
}

export async function previewTeamDeletion(deps: TeamDeletionDeps, headers: Headers, id: string) {
  const identity = await actor(deps, headers)
  return deps.db.transaction().execute(async (trx) => {
    await trx
      .selectFrom('auth.user')
      .select('id')
      .where('id', '=', identity.userId)
      .forShare()
      .execute()
    await trx
      .selectFrom('auth.organization')
      .select('id')
      .where('id', '=', id)
      .forUpdate()
      .execute()
    const state = await lockState(trx, id, identity)
    await activeOwner(deps, trx, identity, state)
    return impact(trx, deps.secret, state)
  })
}

async function bindOwner(trx: Tx, request: Request, state: State) {
  const owner = await trx
    .selectFrom('team_deletion_owners')
    .select('member_id')
    .where('generation', '=', request.generation)
    .where('user_id', '=', state.member.userId)
    .where('member_id', '=', state.member.id)
    .executeTakeFirst()
  if (!owner) throw denied()
}

async function start(deps: LockoutDeps, trx: Tx, state: State, replayKey?: string) {
  const { team, members, member } = state
  const request = await createDeletionRequest(trx, 'organization', team.id, member.userId)
  const { generation, requested_at: requestedAt } = request
  try {
    await freezeTeamAccess(trx, team.id, requestedAt)
  } catch (error) {
    if (error instanceof TeamMappingDetachRequiredError)
      throw new DomainError('conflict', 'scim_mapping_detach_required')
    throw error
  }
  await trx
    .insertInto('deletion_barriers')
    .values({ scope: 'organization', subject_id: team.id, generation })
    .execute()
  await trx
    .insertInto('team_deletion_owners')
    .values(
      members
        .filter((m) => teamRoles(m.role).includes('owner'))
        .map((m) => ({ generation, user_id: m.userId, member_id: m.id })),
    )
    .execute()
  await trx
    .insertInto('deletion_work')
    .values([
      { generation, kind: 'purge', target_id: team.id },
      ...(replayKey
        ? [{ generation, kind: 'team_approval', target_id: replayKey, completed_at: requestedAt }]
        : []),
    ])
    .execute()
  await unpublishTeam(trx, team.id, generation, requestedAt)
  await cancelTeamDeletionBookings(trx, {
    userId: member.userId,
    organizationId: team.id,
    generation,
    requestedAt,
    notify: deps.notify,
  })
  await enqueueTeamNotices(trx, deps.queue, request, members)
  return receipt(request)
}

export async function requestTeamDeletion(
  deps: TeamDeletionDeps,
  headers: Headers,
  input: z.infer<typeof teamConfirmation> & { proofAttemptId?: string },
) {
  const identity = await actor(deps, headers)
  const { organizationId, slug, revision, proofAttemptId } = input
  const key = digest(
    deps.secret,
    'team-approval',
    identity,
    organizationId,
    slug,
    revision,
    proofAttemptId,
    readBindingCookie(headers, bindingCookieName(deps.publicUrl)),
  )
  let state: BrowserState
  let deadline: string | undefined
  return runWithFreshProof(
    deps,
    {
      ...identity,
      headers,
      organizationId,
      operation: REQUEST_TEAM_DELETION,
      proofMode: 'administration',
      input,
      schema: teamConfirmation,
    },
    {
      beforeLocks: organizationContextWriteLock({ kind: 'session', sessionId: identity.sessionId }),
      authorize: async (trx) => {
        state = await lockState(trx, organizationId, identity)
        if (state.request) {
          await bindOwner(trx, state.request, state)
          if (
            !proofAttemptId ||
            state.request.requested_by !== identity.userId ||
            !(await trx
              .selectFrom('deletion_work')
              .select('generation')
              .where('generation', '=', state.request.generation)
              .where('kind', '=', 'team_approval')
              .where('target_id', '=', key)
              .executeTakeFirst())
          )
            throw denied()
          return
        }
        deadline = await activeOwner(deps, trx, identity, state)
      },
      beforeProof: async (trx) => {
        if (state.request) return receipt(state.request)
        // The proof row can itself be locked by a callback. Recompute the
        // affected set only after that wait, before consuming the approval.
        if (
          state.team.slug !== slug ||
          (await impact(trx, deps.secret, state)).revision !== revision
        )
          throw stale()
        return undefined
      },
      changesAuthority: true,
      mutate: async (trx, _input, _binding, _proof, attemptId) => {
        if (!proofAttemptId || proofAttemptId !== attemptId) throw denied()
        const result = await start(deps, trx, state, key)
        await checkTeamWriteDeadline(trx, deadline, deny)
        return result
      },
    },
  )
}

export async function cancelTeamDeletion(
  deps: TeamDeletionDeps,
  headers: Headers,
  input: { receipt: string; proofAttemptId?: string },
) {
  const identity = await actor(deps, headers)
  const target = await deps.db
    .selectFrom('deletion_requests')
    .select(['subject_id', 'generation'])
    .where('receipt', '=', input.receipt)
    .where('scope', '=', 'organization')
    .executeTakeFirst()
  if (!target) throw denied()
  const { subject_id: organizationId, generation } = target
  let state: State
  return runWithFreshProof(
    deps,
    {
      ...identity,
      headers,
      organizationId,
      operation: CANCEL_TEAM_DELETION,
      proofMode: 'administration',
      input,
      schema: teamRecovery,
    },
    {
      authorize: async (trx) => {
        state = await lockState(trx, organizationId, identity)
        await authorizeRecovery(trx, state, generation)
      },
      mutate: async (trx) => {
        return restoreTeam(deps, trx, state, generation)
      },
    },
  )
}

async function authorizeRecovery(trx: Tx, state: State, generation: string) {
  const organizationId = state.team.id
  if (
    !state.request ||
    state.request.generation !== generation ||
    state.request.state !== 'pending'
  )
    throw denied()
  await bindOwner(trx, state.request, state)
  await checkTeamWriteDeadline(trx, state.request.cancel_before.toISOString(), deny)
  try {
    await assertTeamOwnerRemains(trx, organizationId)
  } catch (error) {
    if (error instanceof MemberDepartureOwnerRequiredError) throw ownership()
    throw error
  }
  if (state.policy?.require_sso && !(await hasOtherSsoRecoveryOwner(trx, organizationId)))
    throw ownership()
}

async function restoreTeam(deps: LockoutDeps, trx: Tx, state: State, generation: string) {
  // Only this generation is restored. Account barriers, revocations,
  // cancelled meetings and disabled publication all survive recovery.
  await trx.deleteFrom('deletion_barriers').where('generation', '=', generation).execute()
  await trx
    .updateTable('deletion_work')
    .set({ completed_at: sql`clock_timestamp()` })
    .where('generation', '=', generation)
    .where('kind', '=', 'purge')
    .execute()
  const cancelled = await trx
    .updateTable('deletion_requests')
    .set({ state: 'cancelled' })
    .where('generation', '=', generation)
    .where('state', '=', 'pending')
    .where('cancel_before', '>', sql<Date>`clock_timestamp()`)
    .returningAll()
    .executeTakeFirst()
  if (!cancelled) throw denied()
  await enqueueTeamNotices(trx, deps.queue, cancelled, state.members)
  return receipt(cancelled)
}

export function prepareTeamLockout(deps: LockoutDeps, input: LockoutCase, organizationId: string) {
  return prepareLockout<State>(
    input,
    (fn) =>
      deps.db.transaction().execute(async (trx) => {
        const user = await trx
          .selectFrom('auth.user')
          .select('email')
          .where('id', '=', input.userId)
          .forShare()
          .executeTakeFirst()
        if (user?.email !== input.mailbox) denyLockout()
        await trx
          .selectFrom('auth.organization')
          .select('id')
          .where('id', '=', organizationId)
          .forUpdate()
          .execute()
        const state = await lockMembership(trx, organizationId, input.userId)
        if (
          state.policy?.require_sso &&
          !(await trx
            .selectFrom('sso_recovery_owners')
            .select('member_id')
            .where('organization_id', '=', organizationId)
            .where('member_id', '=', state.member.id)
            .where('user_id', '=', state.member.userId)
            .executeTakeFirst())
        )
          denyLockout()
        return fn(trx, state)
      }),
    async (trx, state) => {
      if (input.action === 'cancel') {
        const request = state.request
        if (!request || request.receipt !== input.target) return denyLockout()
        await authorizeRecovery(trx, state, request.generation)
        const { receipt: _privateReceipt, ...summary } = receipt(request)
        return { revision: request.generation, summary }
      }
      if (state.request || state.team.slug !== input.target) denyLockout()
      const { revision, members, bookings, integrations, estimated, warning } = await impact(
        trx,
        deps.secret,
        state,
      )
      return { revision, summary: { members, bookings, integrations, estimated, warning } }
    },
    async (trx, state) => {
      if (input.action === 'cancel')
        return state.request
          ? restoreTeam(deps, trx, state, state.request.generation)
          : denyLockout()
      return start(deps, trx, state)
    },
  )
}

export async function teamDeletionStatus(deps: TeamDeletionDeps, headers: Headers, id: string) {
  const identity = await actor(deps, headers)
  if (
    !(await deps.db
      .selectFrom('auth.session')
      .select('id')
      .where('userId', '=', identity.userId)
      .where('id', '=', identity.sessionId)
      .where('expiresAt', '>', sql<Date>`clock_timestamp()`)
      .executeTakeFirst())
  )
    throw denied()
  return deletionStatus(deps.db, id, 'organization')
}
