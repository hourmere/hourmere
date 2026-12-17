import { timingSafeEqual } from 'node:crypto'
import {
  assertTeamOwnerRemains,
  hasOtherSsoRecoveryOwner,
  MemberDepartureOwnerRequiredError,
  revokeAccountAccess,
} from '@hourmere/auth'
import { type Database, type Db, type DeletionRequests, setRoutingTargetHealth } from '@hourmere/db'
import {
  type BookingNotifier,
  cancelDeletionBookings,
  DomainError,
  deletionBookingOrganizations,
} from '@hourmere/scheduling'
import { type Selectable, sql, type Transaction } from 'kysely'
import {
  type DeletionQueue,
  deadlines,
  digest,
  estimatedDeadlines,
  queueDeletionMail,
  signature,
  warning,
} from './account-deletion-mail.ts'
import { cancelDeletionProviderCleanup, disconnectDeletionProviders } from './deletion-providers.ts'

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

async function lockAccount(trx: Trx, userId: string) {
  const user = await trx
    .selectFrom('auth.user')
    .select(['id', 'email', 'emailVerified'])
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirst()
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

async function previewState(trx: Trx, secret: string, locked: Locked) {
  const { user, personalOrganizationId, teams, members, policies, requests } = locked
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
        r.state === 'pending',
    )
    if (link) links.push(link)
    else blockedTeams.push(id)
  }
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

async function unpublish(trx: Trx, locked: Locked, request: Request) {
  const {
    user: { id: userId },
    personalOrganizationId: personal,
  } = locked
  const { generation, requested_at: at } = request
  const { rows: events } = await sql<{ id: string; organization_id: string }>`
   SELECT e.id,e.organization_id FROM event_types e
   WHERE e.deleted_at IS NULL AND (e.organization_id=${personal}::uuid OR e.owner_user_id=${userId}
    OR EXISTS (SELECT FROM event_type_hosts h WHERE h.event_type_id=e.id AND h.user_id=${userId}))
   ORDER BY e.id FOR UPDATE`.execute(trx)
  const ids = events.map((e) => e.id)
  await sql`UPDATE event_types SET is_active=false,updated_at=${at} WHERE id=ANY(${ids}::uuid[]) AND is_active`.execute(
    trx,
  )
  for (const org of new Set(events.map((e) => e.organization_id))) {
    await setRoutingTargetHealth(
      trx,
      org,
      events
        .filter((e) => e.organization_id === org)
        .map((e) => ({ eventTypeId: e.id, health: 'unavailable' })),
      at,
    )
  }
  await sql`UPDATE one_time_booking_links SET state='revoked',revoked_at=${at}
   WHERE state='active' AND (organization_id=${personal}::uuid OR event_type_id=ANY(${ids}::uuid[]))`.execute(
    trx,
  )
  await sql`INSERT INTO deletion_work(generation,kind,target_id,completed_at)
   SELECT ${generation},'poll_disabled',id::text,${at} FROM meeting_polls WHERE organization_id=${personal}::uuid OR event_type_id=ANY(${ids}::uuid[])`.execute(
    trx,
  )
  if (!personal) return
  await trx
    .updateTable('routing_forms')
    .set({ enabled: false })
    .where('organization_id', '=', personal)
    .where('enabled', '=', true)
    .execute()
  await trx
    .updateTable('workflow_definitions')
    .set({ enabled: false })
    .where('organization_id', '=', personal)
    .where('enabled', '=', true)
    .execute()
  await trx
    .updateTable('webhooks')
    .set({ is_active: false })
    .where('organization_id', '=', personal)
    .where('is_active', '=', true)
    .execute()
}

function receipt(request: Request) {
  return {
    receipt: request.receipt,
    state: request.state,
    requestedAt: request.requested_at.toISOString(),
    ...deadlines(request),
  }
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
    const request = await trx
      .insertInto('deletion_requests')
      .columns([
        'scope',
        'subject_id',
        'requested_by',
        'requested_at',
        'cancel_before',
        'purge_before',
      ])
      .expression(sql`SELECT 'account',${userId},${userId},t,t+interval '672 hours',t+interval '720 hours'
    FROM (SELECT date_trunc('milliseconds',clock_timestamp()) AS t) instant`)
      .returningAll()
      .executeTakeFirstOrThrow()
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
        ...state.links.map((link) => ({
          generation,
          kind: 'linked_team',
          target_id: link.subject_id,
          payload: { generation: link.generation },
        })),
      ])
      .execute()
    await unpublish(trx, locked, request)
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
  })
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
  })
}

export async function deletionStatus(db: Db, id: string) {
  const request = await db
    .selectFrom('deletion_requests')
    .selectAll()
    .where('scope', '=', 'account')
    .where('receipt', '=', id)
    .executeTakeFirst()
  if (!request) throw denied()
  const counts = await db
    .selectFrom('deletion_work')
    .where('generation', '=', request.generation)
    .select([
      sql<number>`count(*) filter (where kind='provider_cleanup' and completed_at is null)::int`.as(
        'pendingExternalCopies',
      ),
      sql<number>`count(*) filter (where kind='provider_cleanup' and payload->>'outcome'='unresolved')::int`.as(
        'unresolvedExternalCopies',
      ),
      sql<number>`count(*) filter (where kind='booking_cancelled' and (payload->>'outcome'='delivery_failed' or (payload->>'rejected')::int > 0))::int`.as(
        'failedCancellationNotices',
      ),
    ])
    .executeTakeFirstOrThrow()
  return { ...receipt(request), ...counts }
}
