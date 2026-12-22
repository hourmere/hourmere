import { timingSafeEqual } from 'node:crypto'
import {
  assertTeamOwnerRemains,
  hasOtherSsoRecoveryOwner,
  MemberDepartureOwnerRequiredError,
  revokeAccountAccess,
} from '@hourmere/auth'
import type { Database, Db, DeletionRequests } from '@hourmere/db'
import {
  type BookingNotifier,
  cancelDeletionBookings,
  DomainError,
  deletionBookingOrganizations,
} from '@hourmere/scheduling'
import { type Selectable, sql, type Transaction } from 'kysely'
import {
  type DeletionQueue,
  digest,
  queueDeletionMail,
  signature,
  warning,
} from './account-deletion-mail.ts'
import { createDeletionRequest, estimatedDeadlines, receipt } from './deletion-lifecycle.ts'
import {
  denyLockout,
  type LockoutCase,
  type LockoutDeps,
  prepareLockout,
} from './deletion-lockout.ts'
import { cancelDeletionProviderCleanup, disconnectDeletionProviders } from './deletion-providers.ts'
import { unpublishConfiguration } from './team-deletion-unpublish.ts'

type Trx = Transaction<Database>
type Session = { id: string; userId: string; impersonatedBy?: string | null }
export interface AccountDeletionDeps {
  db: Db
  publicUrl: string
  secret: string
  readSession: (headers: Headers) => Promise<Session | null | undefined>
  queue: DeletionQueue
  notify: BookingNotifier
  transferEnabled: boolean
}

const denied = () => new DomainError('forbidden', 'account_deletion_denied')
const stale = () => new DomainError('conflict', 'deletion_preview_changed')
const retry = Symbol('affected set grew')
type Request = Selectable<DeletionRequests>

async function affected(db: Db, userId: string) {
  const { rows } = await sql<{ id: string }>`
   SELECT "organizationId" AS id FROM auth.member WHERE "userId"=${userId}
   UNION SELECT organization_id FROM personal_organizations WHERE user_id=${userId}
   UNION SELECT e.organization_id FROM event_types e LEFT JOIN event_type_hosts h ON e.id=h.event_type_id
     WHERE h.user_id=${userId} OR e.owner_user_id=${userId}
 `.execute(db)
  return new Set([...rows.map((r) => r.id), ...(await deletionBookingOrganizations(db, userId))])
}

async function lockAccount(trx: Trx, userId: string, claiming = false) {
  const user = await trx
    .selectFrom('auth.user')
    .select(['id', 'email', 'emailVerified'])
    .where('id', '=', userId)
    .forUpdate()
    .$if(claiming, (q) => q.skipLocked())
    .executeTakeFirst()
  if (claiming && !user) throw retry
  if (!user?.emailVerified) throw denied()
  const ids = await affected(trx, userId)
  const organizations = [...ids].sort()
  await sql`SELECT id FROM auth.organization WHERE id=ANY(${organizations}::uuid[]) ORDER BY id FOR UPDATE`.execute(
    trx,
  )
  const members = (
    await sql<{ id: string; organizationId: string; userId: string; role: string }>`
   SELECT id,"organizationId","userId",role FROM auth.member WHERE "organizationId"=ANY(${organizations}::uuid[])
   ORDER BY "organizationId",id FOR UPDATE`.execute(trx)
  ).rows
  const policies = (
    await sql<{ organization_id: string; require_sso: boolean; policy_revision: number }>`
   SELECT organization_id,require_sso,policy_revision FROM sso_policies WHERE organization_id=ANY(${organizations}::uuid[])
   ORDER BY organization_id FOR UPDATE`.execute(trx)
  ).rows
  const requests = await trx
    .selectFrom('deletion_requests')
    .selectAll()
    .where('state', 'in', ['pending', 'purging'])
    .where((eb) =>
      eb.or([
        eb.and({ scope: 'account', subject_id: userId }),
        eb.and([
          eb('scope', '=', 'organization'),
          sql<boolean>`subject_id=ANY(${organizations}::text[])`,
        ]),
      ]),
    )
    .orderBy('scope')
    .orderBy('subject_id')
    .forUpdate()
    .$if(claiming, (q) => q.skipLocked())
    .execute()
  for (const id of await affected(trx, userId)) if (!ids.has(id)) throw retry
  const personal = await trx
    .selectFrom('personal_organizations')
    .select('organization_id')
    .where('user_id', '=', userId)
    .executeTakeFirst()
  const personalOrganizationId = personal?.organization_id ?? null
  const teams = members
    .filter((m) => m.userId === userId && m.organizationId !== personalOrganizationId)
    .map((m) => m.organizationId)
  const account = requests.find((r) => r.scope === 'account')
  return {
    user,
    personalOrganizationId,
    teams,
    members,
    policies,
    requests,
    account,
    organizations,
  }
}
type Locked = Awaited<ReturnType<typeof lockAccount>>

// Retry the entire transaction, never append an organization lock out of order.
// Some older public writers take host share locks after the organization lock.
async function withAccount<T>(
  db: Db,
  userId: string,
  fn: (trx: Trx, locked: Locked) => Promise<T>,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction().execute(async (trx) => fn(trx, await lockAccount(trx, userId)))
    } catch (error) {
      if (attempt >= 3 || (error !== retry && (error as { code?: string }).code !== '40P01')) {
        if (error === retry) throw stale()
        throw error
      }
    }
  }
}

async function continuity(trx: Trx, locked: Locked, claim?: Request) {
  const { user, teams, policies, requests } = locked
  const blockedTeams: string[] = []
  const links: Request[] = []
  for (const id of teams) {
    let blocked = false
    try {
      await assertTeamOwnerRemains(trx, id, user.id)
    } catch (error) {
      if (!(error instanceof MemberDepartureOwnerRequiredError)) throw error
      blocked = true
    }
    if (
      policies.some((p) => p.organization_id === id && p.require_sso) &&
      !(await hasOtherSsoRecoveryOwner(trx, id, user.id))
    )
      blocked = true
    if (!blocked) continue
    const link = requests.find(
      (r) =>
        r.scope === 'organization' &&
        r.subject_id === id &&
        r.requested_by === user.id &&
        (r.state === 'pending' || (claim && r.state === 'purging')),
    )
    if (
      link &&
      (!claim ||
        (link.cancel_before <= claim.cancel_before &&
          (await trx
            .selectFrom('deletion_work')
            .select('generation')
            .where('generation', '=', claim.generation)
            .where('kind', '=', 'linked_team')
            .where('target_id', '=', id)
            .where('linked_team_generation', '=', link.generation)
            .executeTakeFirst())))
    )
      links.push(link)
    else blockedTeams.push(id)
  }
  return { blockedTeams, links }
}

/** Follow the request lock order. A skipped dependency never authorizes departure. */
export async function lockAccountForPurge(trx: Trx, userId: string, generation: string) {
  try {
    const locked = await lockAccount(trx, userId, true)
    if (locked.account?.generation !== generation) return false
    return (await continuity(trx, locked, locked.account)).blockedTeams.length === 0
  } catch (error) {
    // A busy actor or an expanded affected set is retried by the scanner.
    if (error === retry) return false
    throw error
  }
}

async function previewState(trx: Trx, secret: string, locked: Locked) {
  const { user, personalOrganizationId, members, policies, requests } = locked
  const { blockedTeams, links } = await continuity(trx, locked)
  // The barrier stops only the personal binding. Its immutable ID changes on
  // replacement, unlike a revision which also changes on routine DNS checks.
  const domain = personalOrganizationId
    ? await trx
        .selectFrom('booking_domains')
        .select('id')
        .where('organization_id', '=', personalOrganizationId)
        .where('state', '!=', 'retiring')
        .executeTakeFirst()
    : undefined
  const revision = digest(
    secret,
    'preview',
    user,
    personalOrganizationId,
    members,
    policies,
    blockedTeams,
    requests.map((r) => r.generation),
    locked.organizations,
    ...(domain ? [domain.id] : []),
  )
  return { revision, blockedTeams, links }
}

async function liveSession(trx: Db, session: Session) {
  const current = await trx
    .selectFrom('auth.session')
    .select('id')
    .where('id', '=', session.id)
    .where('userId', '=', session.userId)
    .forUpdate()
    .executeTakeFirst()
  if (
    !current ||
    !(await trx
      .selectFrom('auth.session')
      .select('id')
      .where('id', '=', current.id)
      .where('expiresAt', '>', sql<Date>`clock_timestamp()`)
      .executeTakeFirst())
  )
    throw denied()
}

function browser(secret: string, headers: Headers) {
  const cookie = headers
    .get('cookie')
    ?.split(';')
    .map((v) => v.trim())
    .filter((v) => /^(?:__Secure-)?better-auth\.session_token=.+/.test(v))
  if (cookie?.length !== 1) throw denied()
  return digest(secret, 'browser', cookie[0])
}

async function actor(deps: AccountDeletionDeps, headers: Headers) {
  const session = await deps.readSession(headers)
  if (!session || session.impersonatedBy) throw denied()
  return session
}

export async function deletionPreview(deps: AccountDeletionDeps, headers: Headers) {
  const session = await actor(deps, headers)
  return withAccount(deps.db, session.userId, async (trx, locked) => {
    if (locked.account) throw denied()
    await liveSession(trx, session)
    const { revision, blockedTeams } = await previewState(trx, deps.secret, locked)
    const {
      rows: [clock],
    } = await sql<{ at: Date }>`SELECT clock_timestamp() AS at`.execute(trx)
    if (!clock) throw denied()
    const dates = estimatedDeadlines(clock.at)
    return {
      revision,
      blockedTeams,
      transferEnabled: deps.transferEnabled,
      exportPath: '/api/v1/bookings/export.csv',
      estimated: dates,
      warning: { en: warning(false, dates), 'zh-CN': warning(true, dates) },
    }
  })
}

async function issue(
  trx: Trx,
  deps: AccountDeletionDeps,
  locked: Pick<Locked, 'user' | 'account'>,
  revision: string,
  session?: { id: string; browser: string },
) {
  const action = session ? 'request' : 'cancel'
  const user = locked.user
  // The actor row lock serializes this budget across web processes and sessions.
  const recent = await trx
    .selectFrom('deletion_proofs')
    .select('id')
    .where('user_id', '=', user.id)
    .where('action', '=', action)
    .where('issued_at', '>', sql<Date>`clock_timestamp()-interval '1 hour'`)
    .limit(3)
    .execute()
  if (recent.length >= 3) return
  const proof = await trx
    .insertInto('deletion_proofs')
    .values({
      action,
      user_id: user.id,
      revision,
      session_id: session?.id ?? null,
      browser_digest: session?.browser ?? null,
      generation: locked.account?.generation ?? null,
      mailbox_digest: digest(deps.secret, 'mailbox', user.email),
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await queueDeletionMail(trx, deps.queue, { kind: 'challenge', id: proof.id })
}

export async function challengeDeletion(
  deps: AccountDeletionDeps,
  headers: Headers,
  revision: string,
) {
  const session = await actor(deps, headers)
  await withAccount(deps.db, session.userId, async (trx, locked) => {
    if (locked.account) throw denied()
    await liveSession(trx, session)
    const preview = await previewState(trx, deps.secret, locked)
    if (preview.blockedTeams.length) throw new DomainError('conflict', 'deletion_owner_required')
    if (preview.revision !== revision) throw stale()
    await issue(trx, deps, locked, revision, {
      id: session.id,
      browser: browser(deps.secret, headers),
    })
  })
}

export async function challengeRecovery(deps: AccountDeletionDeps, email: string) {
  await deps.db.transaction().execute(async (trx) => {
    const user = await trx
      .selectFrom('auth.user as u')
      .innerJoin('deletion_barriers as b', (join) =>
        join.on('b.scope', '=', 'account').on(sql<boolean>`b.subject_id=u.id::text`),
      )
      .select(['u.id', 'u.email', 'u.emailVerified', 'b.generation'])
      .where(sql<string>`lower(u.email)`, '=', email.toLowerCase())
      .where('u.emailVerified', '=', true)
      .forUpdate('u')
      .skipLocked()
      .executeTakeFirst()
    if (!user) return
    const account = await trx
      .selectFrom('deletion_requests')
      .selectAll()
      .where('generation', '=', user.generation)
      .where('scope', '=', 'account')
      .where('subject_id', '=', user.id)
      .forUpdate()
      .skipLocked()
      .executeTakeFirst()
    if (!account || !(await beforeCutoff(trx, account.generation))) return
    await issue(trx, deps, { user, account }, account.generation)
  })
}

function beforeCutoff(db: Db, generation: string) {
  return db
    .selectFrom('deletion_requests')
    .select('generation')
    .where('generation', '=', generation)
    .where('state', '=', 'pending')
    .where('cancel_before', '>', sql<Date>`clock_timestamp()`)
    .executeTakeFirst()
}

async function proofTarget(deps: AccountDeletionDeps, code: string, action: string) {
  const [id, mac] = code.split('.')
  if (!id || !mac || !/^[a-f0-9]{64}$/.test(mac)) throw denied()
  const proof = await deps.db
    .selectFrom('deletion_proofs')
    .selectAll()
    .where('id', '=', id)
    .where('action', '=', action)
    .executeTakeFirst()
  if (!proof || !timingSafeEqual(Buffer.from(signature(deps.secret, proof)), Buffer.from(mac)))
    throw denied()
  return proof
}

export async function confirmDeletion(
  deps: AccountDeletionDeps,
  headers: Headers,
  revision: string,
  code: string,
) {
  const proof = await proofTarget(deps, code, 'request')
  if (proof.browser_digest !== browser(deps.secret, headers) || proof.revision !== revision)
    throw denied()
  const session = await deps.readSession(headers)
  if (
    session &&
    (session.impersonatedBy || session.id !== proof.session_id || session.userId !== proof.user_id)
  )
    throw denied()
  return withAccount(deps.db, proof.user_id, async (trx, locked) => {
    const userId = locked.user.id
    if (locked.account) {
      // Only an exact retry from the original browser can retrieve its receipt
      // after revocation. The consumed proof cannot authorize another write.
      const used = await trx
        .selectFrom('deletion_proofs')
        .select('id')
        .where('id', '=', proof.id)
        .where('generation', '=', locked.account.generation)
        .where('consumed_at', 'is not', null)
        .where(sql<boolean>`issued_at+interval '10 minutes'>clock_timestamp()`)
        .executeTakeFirst()
      if (!used) throw denied()
      return receipt(locked.account)
    }
    if (!session) throw denied()
    const state = await previewState(trx, deps.secret, locked)
    if (state.blockedTeams.length) throw new DomainError('conflict', 'deletion_owner_required')
    if (state.revision !== revision) throw stale()
    await trx
      .selectFrom('deletion_proofs')
      .select('id')
      .where('id', '=', proof.id)
      .forUpdate()
      .executeTakeFirstOrThrow()
    await liveSession(trx, session)
    const request = await createDeletionRequest(trx, 'account', userId, userId)
    const generation = request.generation
    const consumed = await trx
      .updateTable('deletion_proofs')
      .set({ generation, consumed_at: request.requested_at })
      .where('id', '=', proof.id)
      .where('user_id', '=', session.userId)
      .where('session_id', '=', session.id)
      .where('revision', '=', revision)
      .where('action', '=', 'request')
      .where('consumed_at', 'is', null)
      .where('mailbox_digest', '=', digest(deps.secret, 'mailbox', locked.user.email))
      .where(sql<boolean>`issued_at+interval '10 minutes'>clock_timestamp()`)
      .returning('id')
      .executeTakeFirst()
    if (!consumed) throw denied()
    return applyAccountRequest(trx, deps, locked, request, state.links)
  })
}

async function applyAccountRequest(
  trx: Trx,
  deps: LockoutDeps,
  locked: Locked,
  request: Request,
  links: Request[],
) {
  const userId = locked.user.id
  const generation = request.generation
  const personalOrganizationId = locked.personalOrganizationId
  await trx
    .insertInto('deletion_barriers')
    .values([
      { scope: 'account', subject_id: userId, generation },
      ...(personalOrganizationId
        ? [{ scope: 'organization', subject_id: personalOrganizationId, generation }]
        : []),
    ])
    .execute()
  await trx
    .insertInto('deletion_work')
    .values([
      { generation, kind: 'purge', target_id: userId },
      {
        generation,
        kind: 'profile_unpublished',
        target_id: userId,
        completed_at: request.requested_at,
      },
      ...links.map((link) => ({
        generation,
        kind: 'linked_team',
        target_id: link.subject_id,
        payload: { generation: link.generation },
      })),
    ])
    .execute()
  await unpublishConfiguration(
    trx,
    personalOrganizationId,
    generation,
    request.requested_at,
    userId,
  )
  const context = {
    generation,
    userId,
    personalOrganizationId,
    requestedAt: request.requested_at,
  }
  await cancelDeletionBookings(trx, { ...context, notify: deps.notify })
  await disconnectDeletionProviders(trx, context)
  await revokeAccountAccess(trx, userId)
  await queueDeletionMail(trx, deps.queue, { kind: 'pending', id: generation })
  return receipt(request)
}

export async function cancelDeletion(deps: AccountDeletionDeps, code: string) {
  const proof = await proofTarget(deps, code, 'cancel')
  return withAccount(deps.db, proof.user_id, async (trx, locked) => {
    const request = locked.account
    if (
      !request ||
      request.generation !== proof.generation ||
      request.generation !== proof.revision
    )
      throw denied()
    const generation = request.generation
    await trx
      .selectFrom('deletion_proofs')
      .select('id')
      .where('id', '=', proof.id)
      .forUpdate()
      .executeTakeFirstOrThrow()
    if (!(await beforeCutoff(trx, generation))) throw denied()
    const consumed = await trx
      .updateTable('deletion_proofs')
      .set({ consumed_at: sql`clock_timestamp()` })
      .where('id', '=', proof.id)
      .where('generation', '=', generation)
      .where('action', '=', 'cancel')
      .where('mailbox_digest', '=', digest(deps.secret, 'mailbox', locked.user.email))
      .where('consumed_at', 'is', null)
      .where(sql<boolean>`issued_at+interval '10 minutes'>clock_timestamp()`)
      .returning('id')
      .executeTakeFirst()
    if (!consumed) throw denied()
    return restoreAccount(trx, deps, generation)
  })
}

async function restoreAccount(trx: Trx, deps: LockoutDeps, generation: string) {
  await cancelDeletionProviderCleanup(trx, generation)
  await trx.deleteFrom('deletion_barriers').where('generation', '=', generation).execute()
  await trx
    .updateTable('deletion_work')
    .set({ completed_at: sql`clock_timestamp()` })
    .where('generation', '=', generation)
    .where('kind', '=', 'purge')
    .execute()
  await queueDeletionMail(trx, deps.queue, { kind: 'cancelled', id: generation })
  const cancelled = await trx
    .updateTable('deletion_requests')
    .set({ state: 'cancelled' })
    .where('generation', '=', generation)
    .where('state', '=', 'pending')
    .where('cancel_before', '>', sql<Date>`clock_timestamp()`)
    .returningAll()
    .executeTakeFirst()
  if (!cancelled) throw denied()
  return receipt(cancelled)
}

export function prepareAccountLockout(deps: LockoutDeps, input: LockoutCase) {
  return prepareLockout<Locked>(
    input,
    (fn) => withAccount(deps.db, input.userId, fn),
    async (trx, locked) => {
      if (locked.user.email !== input.mailbox) denyLockout()
      if (input.action === 'cancel') {
        const request = locked.account
        if (
          !request ||
          request.receipt !== input.target ||
          !(await beforeCutoff(trx, request.generation))
        )
          return denyLockout()
        const { receipt: _privateReceipt, ...summary } = receipt(request)
        return { revision: request.generation, summary }
      }
      if (locked.account || !locked.personalOrganizationId) return denyLockout()
      const org = await trx
        .selectFrom('auth.organization')
        .select('slug')
        .where('id', '=', locked.personalOrganizationId)
        .executeTakeFirst()
      if (org?.slug !== input.target) denyLockout()
      const { revision, blockedTeams, links } = await previewState(trx, deps.secret, locked)
      if (blockedTeams.length) denyLockout()
      const { at } = await trx
        .selectNoFrom(sql<Date>`clock_timestamp()`.as('at'))
        .executeTakeFirstOrThrow()
      const dates = estimatedDeadlines(at)
      return {
        revision,
        summary: {
          linkedTeams: links.length,
          estimated: dates,
          warning: { en: warning(false, dates), 'zh-CN': warning(true, dates) },
        },
      }
    },
    async (trx, locked) => {
      if (input.action === 'cancel')
        return locked.account ? restoreAccount(trx, deps, locked.account.generation) : denyLockout()
      const { links, blockedTeams } = await continuity(trx, locked)
      if (blockedTeams.length) denyLockout()
      const request = await createDeletionRequest(trx, 'account', input.userId, input.userId)
      return applyAccountRequest(trx, deps, locked, request, links)
    },
  )
}

export async function deletionStatus(
  db: Db,
  id: string,
  scope: 'account' | 'organization' = 'account',
) {
  // Batches move outcomes to anonymous counters as they remove work rows.
  // Read both halves with one snapshot so no committed result disappears.
  const request = await db
    .selectFrom('deletion_requests as r')
    .leftJoin('deletion_work as w', 'w.generation', 'r.generation')
    .selectAll('r')
    .select([
      sql<number>`count(*) filter (where kind='provider_cleanup' and completed_at is null)::int`.as(
        'pendingExternalCopies',
      ),
      sql<number>`r.unresolved_copies + count(*) filter (where kind='provider_cleanup' and payload->>'outcome'='unresolved')::int`.as(
        'unresolvedExternalCopies',
      ),
      sql<number>`r.failed_notices + count(*) filter (where kind='booking_cancelled' and (payload->>'outcome'='delivery_failed' or (payload->>'rejected')::int > 0))::int`.as(
        'failedCancellationNotices',
      ),
    ])
    .where('r.scope', '=', scope)
    .where('r.receipt', '=', id)
    .groupBy('r.generation')
    .executeTakeFirst()
  if (!request) throw denied()
  const { pendingExternalCopies, unresolvedExternalCopies, failedCancellationNotices } = request
  return {
    ...receipt(request),
    pendingExternalCopies,
    unresolvedExternalCopies,
    failedCancellationNotices,
  }
}
