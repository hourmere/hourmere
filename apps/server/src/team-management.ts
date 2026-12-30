import {
  checkTeamManagementAccess,
  type Principal,
  TeamManagementError,
  type TeamManager,
} from '@hourmere/auth'
import type { Database, Db } from '@hourmere/db'
import { scimSuspended } from '@hourmere/db/scim-suspension'
import { teamWriteTransaction } from '@hourmere/db/team-write'
import { DomainError } from '@hourmere/scheduling/errors'
import { createMiddleware } from 'hono/factory'
import { sql, type Transaction } from 'kysely'
import type { CallerEnv } from './caller.ts'
import type { CallerMiddleware } from './openapi.ts'

const denied = () => new DomainError('forbidden', 'team_management_access_denied')
export const EXPECTED_ORGANIZATION_HEADER = 'X-Expected-Organization-Id'
export const ORGANIZATION_CONTEXT_CHANGED =
  'organization_context_changed: reload the page before trying this team write again'
const uuid = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
const contextChanged = () =>
  new DomainError(
    'conflict',
    'organization_context_changed',
    'Your team context changed. Reload the page before trying again.',
  )

async function check(...args: Parameters<typeof checkTeamManagementAccess>) {
  try {
    return await checkTeamManagementAccess(...args)
  } catch (error) {
    if (!(error instanceof TeamManagementError)) throw error
    if (error.code === 'organization_context_changed') throw contextChanged()
    throw new DomainError('forbidden', error.code)
  }
}

/**
 * Bind existing event-type web writes to their draft's organization. Scheduling calls this
 * inside its write transaction, before taking any locks. Reuse the shared management
 * check and its user → organization → member → session locks; never trust the header as
 * membership or role authority. API-key/OAuth bindings remain independent of web context.
 */
export function organizationWriteAccess(principal: Principal, expectedOrganizationId?: string) {
  return async (db: Db, organizationId: string, targetId?: string): Promise<void> => {
    if (principal.kind !== 'session') return
    // A missing header cannot distinguish a personal form from an old team form whose
    // session has since switched or fallen back to personal after membership removal.
    if (expectedOrganizationId === undefined) throw contextChanged()
    await check(
      db,
      principal,
      organizationId,
      true,
      {
        expectedOrganizationId,
        allowPersonal: true,
      },
      principal.customRoleAuthorization?.available === true &&
        expectedOrganizationId.toLowerCase() === principal.organization.id.toLowerCase(),
    )
    if (targetId !== undefined) {
      // Do not distinguish another organization's object from a missing object. The same
      // recoverable refusal also prevents an expected=current forgery targeting another team.
      if (!uuid(targetId)) throw contextChanged()
      const target = await db
        .selectFrom('event_types')
        .select('id')
        .where('id', '=', targetId)
        .where('organization_id', '=', organizationId)
        .where('deleted_at', 'is', null)
        .where((eb) =>
          eb.or([eb('owner_user_id', 'is', null), eb('owner_user_id', '=', principal.user.id)]),
        )
        .executeTakeFirst()
      if (!target) throw contextChanged()
    }
  }
}

/**
 * Bind webhook reads and writes to their opening space using the shared expected-team
 * policy. Personal webhooks remain available in their matching personal space. Writes
 * from the caller's own stale personal space receive a recoverable context conflict;
 * other stale expectations require management authority before reporting drift.
 */
export function organizationContextAccess(
  principal: Principal,
  expectedOrganizationId: string | undefined,
  write = false,
  lock: boolean | 'key share' = false,
  admitCustomMember = false,
) {
  return async (db: Db, organizationId: string): Promise<void> => {
    if (principal.kind !== 'session') return
    if (expectedOrganizationId === undefined) {
      if (write) throw contextChanged()
      return
    }
    if (!uuid(expectedOrganizationId)) throw write ? contextChanged() : denied()
    // Only this user's personal space is recoverable after switching to a team. Keep
    // reads and other users' personal organizations on the shared expected-team rule.
    const ownPersonal = write
      ? await db
          .selectFrom('personal_organizations')
          .select('organization_id')
          .where('organization_id', '=', expectedOrganizationId)
          .where('user_id', '=', principal.user.id)
          .executeTakeFirst()
      : undefined
    // This is context admission. The operation's service checks grants on its own snapshot.
    await check(
      db,
      principal,
      organizationId,
      lock,
      {
        expectedOrganizationId,
        allowPersonal:
          ownPersonal !== undefined ||
          expectedOrganizationId.toLowerCase() === principal.organization.id.toLowerCase(),
      },
      admitCustomMember &&
        principal.customRoleAuthorization?.available === true &&
        expectedOrganizationId.toLowerCase() === principal.organization.id.toLowerCase(),
    )
  }
}

/** Verify the current space on the same snapshot as a member-visible browser projection. */
export async function organizationMemberReadAccess(db: Db, principal: Principal) {
  const id = principal.organization.id
  await check(db, principal, id, false, { expectedOrganizationId: id, allowPersonal: true }, true)
}

/** Share context ordering with native switches, without taking actor or team row locks. */
export function organizationContextWriteLock(
  principal: Principal | { kind: 'session'; sessionId: string },
) {
  return async (db: Db): Promise<void> => {
    if (principal.kind !== 'session') return
    // Refuse contention promptly rather than filling the app pool behind a switch.
    const lock = await sql<{
      locked: boolean
    }>`SELECT pg_try_advisory_xact_lock_shared(hashtextextended(${`hourmere.organization-context:${principal.sessionId}`}, 0)) AS locked`.execute(
      db,
    )
    if (!lock.rows[0]?.locked) throw contextChanged()
  }
}

/**
 * Host booking actions keep their existing explicit-ID authority. Browser callers may
 * additionally bind the action to its opening organization; older clients and credentials
 * retain their existing contract. Run first inside the service's write transaction so the
 * live context and membership remain valid through commit, without granting management roles.
 */
export function bookingWriteAccess(principal: Principal, expectedOrganizationId?: string) {
  return async (db: Db, organizationId: string): Promise<void> => {
    if (principal.kind !== 'session' || expectedOrganizationId === undefined) return
    if (
      !uuid(expectedOrganizationId) ||
      !uuid(principal.user.id) ||
      !uuid(principal.sessionId) ||
      expectedOrganizationId.toLowerCase() !== organizationId.toLowerCase() ||
      organizationId.toLowerCase() !== principal.organization.id.toLowerCase()
    )
      throw contextChanged()

    // A context transition uses its dedicated lock pool and then reads the app database.
    // Booking writes may overlap; only an exclusive context transition should conflict.
    // Refuse that contention promptly so waiting transactions cannot fill the lock pool.
    await organizationContextWriteLock(principal)(db)
    const user = await db
      .selectFrom('auth.user')
      .select('emailVerified')
      .where('id', '=', principal.user.id)
      .forShare()
      .executeTakeFirst()
    const organization = await db
      .selectFrom('auth.organization')
      .select('id')
      .where('id', '=', organizationId)
      .forShare()
      .executeTakeFirst()
    const member = await db
      .selectFrom('auth.member')
      .select('id')
      .where('userId', '=', principal.user.id)
      .where('organizationId', '=', organizationId)
      .where((eb) =>
        eb.not(
          scimSuspended(organizationId, principal.user.id, principal.scimResourcesEnabled === true),
        ),
      )
      .forShare()
      .executeTakeFirst()
    const session = await db
      .selectFrom('auth.session')
      .select(['expiresAt', 'activeOrganizationId'])
      .where('id', '=', principal.sessionId)
      .where('userId', '=', principal.user.id)
      .forShare()
      .executeTakeFirst()
    if (!user?.emailVerified || !organization || !member || !session) throw contextChanged()
    const validity = await db
      .selectNoFrom(
        sql<boolean>`${session.expiresAt}::timestamptz > clock_timestamp()`.as('active'),
      )
      .executeTakeFirstOrThrow()
    if (!validity.active) throw contextChanged()

    const activeMember =
      session.activeOrganizationId && uuid(session.activeOrganizationId)
        ? await db
            .selectFrom('auth.member')
            .select('id')
            .where('userId', '=', principal.user.id)
            .where('organizationId', '=', session.activeOrganizationId)
            .where((eb) =>
              eb.not(
                scimSuspended(
                  eb.ref('organizationId'),
                  eb.ref('userId'),
                  principal.scimResourcesEnabled === true,
                ),
              ),
            )
            .executeTakeFirst()
        : undefined
    const personal = activeMember
      ? undefined
      : await db
          .selectFrom('personal_organizations')
          .select('organization_id')
          .where('user_id', '=', principal.user.id)
          .executeTakeFirst()
    const effectiveOrganizationId = activeMember
      ? session.activeOrganizationId
      : personal?.organization_id
    if (effectiveOrganizationId?.toLowerCase() !== organizationId.toLowerCase())
      throw contextChanged()
  }
}

/** Session-only entry; consumers recheck team authority inside their own locked service. */
export function teamManagementSessionCaller(caller: CallerMiddleware) {
  return createMiddleware<CallerEnv>(async (c, next) => {
    // Authorization selects the agent credential boundary, even with a valid cookie.
    // Never let a session resolver grant team-management privileges to that request.
    if (c.req.raw.headers.has('authorization')) throw denied()
    const response = await caller(c, next)
    if (response instanceof Response && response.status === 401) {
      c.header('WWW-Authenticate', undefined)
      throw denied()
    }
    return response
  })
}

/**
 * Shared entry for new team-management web routes.
 *
 * In a RouteModule, create `const access = teamManagementAccess(db, caller)` and declare
 * `middleware: access.middleware`. Authorization-bearing requests are denied before session
 * resolution. Cookie callers retain requireCaller's Origin/Referer checks, followed by fresh
 * verified team owner/admin facts; missing or invalid sessions get the same access denial.
 * A supplied expected team is checked before current-team eligibility: only its current
 * owner/admin may receive a context-change conflict after switching to another space.
 * Bind read targets with `access.read(principal, teamId, ...)`. Read and validate the
 * request body before calling `access.write(principal, teamId, ...)`.
 * Member reads use `memberReadMiddleware` and `readMember` instead. Set
 * `{ memberReadScope: 'own_row' }` only for batch services that constrain ordinary members
 * to their own rows; otherwise expected-team membership is allowed only for a self target.
 * `readMember` rechecks the explicit team and live context before passing an actor to the
 * projection service, which must scope targets by that actor's organization and role.
 * Pass `{ expectedOrganizationId }` as the fourth argument for organization-bound writes;
 * the shared check also verifies the session's current organization under its locks.
 *
 * `write` owns a READ COMMITTED transaction. All database writes must use its `trx` and
 * returned actor, with target objects scoped to actor.organizationId. It rechecks eligibility
 * under user → organization → member locks (then the session), held through callback commit.
 * Do not acquire these locks before calling it, nest another transaction, or do provider I/O
 * in the callback. Callback failures roll back the entire write.
 *
 * Every eligibility denial is the same 403 team_management_access_denied, including missing
 * teams: this check reveals no target existence. It grants management entry only; consumers
 * must enforce operation/target rules (e.g. owner-only role changes). Expected-organization
 * context drift checks are a separate layer; teamId must come from the bound operation/target,
 * never be silently replaced by the active organization. Existing API-key/OAuth routes keep
 * their own authorization and organization bindings.
 */
export function teamManagementAccess(
  db: Db,
  caller: CallerMiddleware,
  options: { memberReadScope?: 'own_row' } = {},
) {
  const sessionCaller = teamManagementSessionCaller(caller)
  async function expectedContext(
    principal: Principal,
    expectedOrganizationId?: string,
    allowMemberRead = false,
  ) {
    if (expectedOrganizationId === undefined) return
    if (!uuid(expectedOrganizationId)) throw denied()
    await check(
      db,
      principal,
      expectedOrganizationId,
      false,
      { expectedOrganizationId, allowPersonal: false },
      allowMemberRead,
    )
  }
  const sessionOnly = createMiddleware<CallerEnv>(async (c, next) => {
    await expectedContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER))
    await check(db, c.var.principal, c.var.principal.organization.id)
    await next()
  })
  // Ordinary members can inspect a self target or a batch whose service always
  // restricts them to their own row. Consumers must still bind/recheck the team.
  const memberRead = createMiddleware<CallerEnv>(async (c, next) => {
    const expectedOrganizationId = c.req.header(EXPECTED_ORGANIZATION_HEADER)
    // Refuse a different explicit batch target before distinguishing context drift.
    if (
      options.memberReadScope === 'own_row' &&
      expectedOrganizationId !== undefined &&
      expectedOrganizationId.toLowerCase() !== c.req.param('teamId')?.toLowerCase()
    )
      throw denied()
    await expectedContext(
      c.var.principal,
      expectedOrganizationId,
      options.memberReadScope === 'own_row' ||
        c.req.param('memberUserId')?.toLowerCase() === c.var.principal.user.id.toLowerCase(),
    )
    await check(db, c.var.principal, c.var.principal.organization.id, false, undefined, true)
    await next()
  })
  return {
    middleware: [sessionCaller, sessionOnly] as [CallerMiddleware, typeof sessionOnly],
    memberReadMiddleware: [sessionCaller, memberRead] as [CallerMiddleware, typeof memberRead],
    /** Recheck the bound team before loading any read data; no provider I/O. */
    async read<T>(
      principal: Principal,
      teamId: string,
      operation: (db: Db, actor: TeamManager) => Promise<T>,
      options?: { expectedOrganizationId: string },
    ): Promise<T> {
      const actor = await check(
        db,
        principal,
        teamId,
        false,
        options && { ...options, allowPersonal: false },
      )
      if (actor.role === 'member') throw denied()
      return operation(db, { ...actor, role: actor.role })
    },
    /** Recheck a member read's explicit team and current browser context before data. */
    async readMember<T>(
      principal: Principal,
      teamId: string,
      operation: (db: Db, actor: Awaited<ReturnType<typeof check>>) => Promise<T>,
      expectedOrganizationId?: string,
    ): Promise<T> {
      // The expected space cannot redirect a read to a different target team.
      if (
        (expectedOrganizationId === undefined &&
          teamId.toLowerCase() !== principal.organization.id.toLowerCase()) ||
        (expectedOrganizationId !== undefined &&
          expectedOrganizationId.toLowerCase() !== teamId.toLowerCase())
      )
        throw denied()
      const actor = await check(
        db,
        principal,
        teamId,
        false,
        { expectedOrganizationId: expectedOrganizationId ?? teamId, allowPersonal: false },
        true,
      )
      return operation(db, actor)
    },
    write<T>(
      principal: Principal,
      teamId: string,
      operation: (trx: Transaction<Database>, actor: TeamManager) => Promise<T>,
      options?: { expectedOrganizationId: string },
    ): Promise<T> {
      return teamWriteTransaction(
        db.transaction().setIsolationLevel('read committed'),
        async (trx) => {
          const actor = await check(
            trx,
            principal,
            teamId,
            true,
            options && {
              expectedOrganizationId: options.expectedOrganizationId,
              allowPersonal: false,
            },
          )
          if (actor.role === 'member') throw denied()
          return operation(trx, { ...actor, role: actor.role })
        },
      )
    },
  }
}
