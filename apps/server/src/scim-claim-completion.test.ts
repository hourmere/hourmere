import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { pathToFileURL } from 'node:url'
import { serve } from '@hono/node-server'
import {
  createAuth,
  createAuthPool,
  createCallerResolver,
  ensurePersonalOrganization,
  type ReserveInvitationEmail,
  type ScimClaimCompletion,
  type SignupPolicy,
  scimClaimCompletion,
} from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import {
  createTestDatabase,
  type TestDatabase,
  takePoolOrderViolations,
} from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import {
  createInvitationEmailDispatcher,
  INVITATION_EMAIL_JOB,
  invitationEmailJob,
  reserveInvitationEmailBudget,
} from '@hourmere/notifications'
import { sql } from 'kysely'
import type pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { manageInvitation } from '../../../packages/auth/src/invitations.ts'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import type { ScimResourceHandler } from './scim.ts'
import { insertHistoricalScimClaim } from './scim-claims-fixture.ts'
import { SCIM_URN } from './scim-discovery.ts'
import { scimDiscovery } from './scim-discovery-fixture.ts'
import { type ScimUserCreationDeps, scimUserCreation } from './scim-user-create.ts'
import { scimUserReplacement } from './scim-user-replace.ts'
import { scimUserRetirement } from './scim-user-retirement.ts'
import { scimUsers } from './scim-users.ts'
import { productionAppOptions, productionAuthOptions } from './server.ts'

// Claim completion through invitation acceptance (docs/scim.md), over real HTTP on a socket and
// real Postgres. Expectations come from the design and the rows read back, never from the
// completion's helpers, so a weakened protection fails here.
const serverUrl = process.env.DATABASE_URL
const design = readFileSync(new URL('../../../docs/scim.md', import.meta.url), 'utf8')
const words = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', '\\s+')
const says = (sentence: string) => new RegExp(words(sentence)).test(design)
// Better Auth's trusted origin; requests go to the socket and name this origin.
const origin = 'http://localhost:4389'
const secret = 'synthetic-scim-claim-completion-cookie-signing-secret'
const open: SignupPolicy = { mode: 'open', allowedDomains: [] }
const roomy = {
  secret,
  invitationInviterMaxPerHour: 1000,
  invitationInviterMaxPerDay: 1000,
  invitationTeamMaxPerHour: 1000,
  invitationTeamMaxPerDay: 1000,
}
// The acceptance's existing uniform refusal.
const denied = { code: 'TEAM_MANAGEMENT_ACCESS_DENIED', message: 'team_management_access_denied' }
const inviterLeft = 'INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION'
type Json = Record<string, unknown>
type Factory = typeof createAuth

function moduleUrl(source: string, location: URL, replacements: Record<string, string> = {}) {
  const javascript = stripTypeScriptTypes(source).replace(
    /from '([^']+)'/g,
    (_, specifier: string) => {
      let resolved = replacements[specifier]
      if (!resolved) {
        if (specifier.startsWith('.')) resolved = new URL(specifier, location).href
        else {
          try {
            resolved = import.meta.resolve(specifier)
          } catch {
            resolved = pathToFileURL(createRequire(location).resolve(specifier)).href
          }
        }
      }
      return `from '${resolved}'`
    },
  )
  return `data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`
}
function mutated(location: URL, mutations: [string, string][]) {
  let source = readFileSync(location, 'utf8')
  for (const [from, to] of mutations) {
    expect(source.split(from).length - 1, from).toBe(1)
    source = source.replace(from, to)
  }
  return source
}
const completionLocation = new URL('../../../packages/auth/src/scim-claims.ts', import.meta.url)
/** A copy of the completion, passed to the real createAuth as the test dependency. */
async function completionCopy(...mutations: [string, string][]): Promise<ScimClaimCompletion> {
  const copy = await import(moduleUrl(mutated(completionLocation, mutations), completionLocation))
  return copy.scimClaimCompletion
}
/** createAuth whose invitation acceptance policy is a copy. */
async function authCopy(...mutations: [string, string][]): Promise<Factory> {
  const policy = new URL('../../../packages/auth/src/team-role-policy.ts', import.meta.url)
  const index = new URL('../../../packages/auth/src/index.ts', import.meta.url)
  const copy = await import(
    moduleUrl(readFileSync(index, 'utf8'), index, {
      './team-role-policy.ts': moduleUrl(mutated(policy, mutations), policy),
    })
  )
  return copy.createAuth
}
/** A copy of the server assembly. */
async function serverCopy(...mutations: [string, string][]): Promise<typeof import('./server.ts')> {
  const location = new URL('./server.ts', import.meta.url)
  const javascript = stripTypeScriptTypes(mutated(location, mutations)).replace(
    /((?:from|import)\s*)'([^']+)'/g,
    (_, prefix: string, specifier: string) =>
      `${prefix}'${specifier.startsWith('.') ? new URL(specifier, location).href : import.meta.resolve(specifier)}'`,
  )
  return import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)
}

describe.skipIf(!serverUrl)('SCIM claim completion through invitation acceptance', () => {
  let owned: TestDatabase
  let db: Db
  let authPool: pg.Pool
  let stopJobs: (() => Promise<void>) | undefined
  let enqueueInvitation: ReturnType<typeof createInvitationEmailDispatcher>
  const servers: ReturnType<typeof serve>[] = []

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'scim_claims' })
    db = createDb(owned.pool)
    authPool = createAuthPool(owned.url, open)
    const jobs = createJobs({
      connectionString: owned.url,
      definitions: [invitationEmailJob()],
      work: false,
      migrate: true,
      maxConnections: 2,
      log: () => {},
    })
    stopJobs = () => jobs.stop()
    await jobs.start()
    enqueueInvitation = createInvitationEmailDispatcher({ db, queue: jobs })
    // Injected failure after the completion: the acceptance's session switch, for
    // refuse-session-* accounts only.
    await sql`CREATE FUNCTION test_refuse_session() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW."activeOrganizationId" IS DISTINCT FROM OLD."activeOrganizationId" AND EXISTS (
          SELECT 1 FROM auth."user" WHERE id = NEW."userId" AND email LIKE 'refuse-session-%') THEN
          RAISE EXCEPTION 'injected session failure';
        END IF;
        RETURN NEW;
      END $$`.execute(db)
    await sql`CREATE TRIGGER test_refuse_session BEFORE UPDATE ON auth.session
      FOR EACH ROW EXECUTE FUNCTION test_refuse_session()`.execute(db)
  })
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())
  afterAll(async () => {
    await Promise.all(
      servers.map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))),
    )
    try {
      await Promise.all([stopJobs?.(), authPool?.end()])
    } finally {
      await owned?.drop()
    }
  })

  const unique = () => randomBytes(6).toString('hex')
  async function account(email: string, emailVerified = true) {
    return (
      await db
        .insertInto('auth.user')
        // Better Auth stores addresses lower-cased.
        .values({ name: `Person ${unique()}`, email: email.toLowerCase(), emailVerified })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id
  }
  /** An account as sign-up leaves it: a verified address and a personal organization. */
  async function person(email: string, emailVerified = true) {
    const id = await account(email, emailVerified)
    await ensurePersonalOrganization(db, id)
    return id
  }
  /** A browser session of that account, as Better Auth signs its cookie. */
  async function signIn(userId: string, activeOrganizationId: string | null = null) {
    const token = randomBytes(24).toString('base64url')
    const { id } = await db
      .insertInto('auth.session')
      .values({
        userId,
        token,
        activeOrganizationId,
        expiresAt: new Date(Date.now() + 3_600_000),
        updatedAt: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const signature = createHmac('sha256', secret).update(token).digest('base64')
    return {
      sessionId: id,
      cookie: `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`,
    }
  }
  async function token(organizationId: string) {
    const value = `scim_${randomBytes(32).toString('base64url')}`
    await db
      .insertInto('scim_provisioning_tokens')
      .values({
        organization_id: organizationId,
        name: 'Synthetic IdP',
        token_hash: createHash('sha256').update(value).digest('base64url'),
      })
      .execute()
    return value
  }
  /** A team whose earliest owner invites, with an administrator and a member. */
  async function team() {
    const id = (
      await db
        .insertInto('auth.organization')
        .values({ name: `Team ${unique()}`, slug: `team-${unique()}`, createdAt: new Date() })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id
    const memberEmail = `member-${unique()}@example.com`
    const people = {
      owner: await person(`owner-${unique()}@example.com`),
      admin: await person(`admin-${unique()}@example.com`),
      member: await person(memberEmail),
    }
    for (const [user, role, minutes] of [
      [people.owner, 'owner', 0],
      [people.admin, 'admin', 10],
      [people.member, 'member', 20],
    ] as const)
      await db
        .insertInto('auth.member')
        .values({
          organizationId: id,
          userId: user,
          role,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, minutes)),
        })
        .execute()
    return { id, people, memberEmail, secret: await token(id) }
  }
  type Team = Awaited<ReturnType<typeof team>>

  const reserveInvitation: ReserveInvitationEmail = (trx, input, now) =>
    reserveInvitationEmailBudget(trx, input, roomy, now)
  const creationDeps: ScimUserCreationDeps = {
    get db() {
      return db
    },
    signup: open,
    reserve: reserveInvitation,
    enqueue: (payload) => enqueueInvitation(payload),
  }
  // The resource test flag: discovery, reads and User writes injected in code.
  const flagged: ScimResourceHandler = (request) =>
    scimDiscovery(request) ??
    scimUserCreation(creationDeps)(request) ??
    scimUserReplacement(db)(request) ??
    scimUserRetirement(db)(request) ??
    scimUsers(db)(request)

  async function listen(fetch: (request: Request) => Response | Promise<Response>) {
    const port = await new Promise<number>((resolve) => {
      servers.push(serve({ fetch, port: 0, hostname: '127.0.0.1' }, (info) => resolve(info.port)))
    })
    return `http://127.0.0.1:${port}`
  }
  type Served = { url: string; auth: ReturnType<Factory> }
  /**
   * Real Better Auth on the shared auth pool, with the given completion as the only test
   * dependency (none means production's wiring), and the flagged SCIM resources.
   */
  async function instance(
    completion: ScimClaimCompletion | undefined = scimClaimCompletion,
    factory: Factory = createAuth,
  ): Promise<Served> {
    const auth = factory({
      pool: authPool,
      db,
      baseURL: origin,
      secret,
      signup: open,
      scimResourcesEnabled: true,
      mailer: { send: async () => {} },
      reserveInvitationEmail: reserveInvitation,
      enqueueInvitationEmail: enqueueInvitation,
      ...(completion ? { scimClaims: completion } : {}),
    })
    const app = createApp({
      authHandler: auth.handler,
      resolveCaller: createCallerResolver({ auth, db }),
      checkDb: async () => {},
      publicUrl: origin,
      scim: { db, enabled: true, resources: flagged },
    })
    return { url: await listen(app.fetch), auth }
  }

  async function provision(
    served: { url: string },
    organization: Team,
    address: string,
    identifiers: { userName: string; externalId?: string } = { userName: `user-${unique()}` },
  ) {
    const response = await fetch(`${served.url}/scim/v2/${organization.id}/Users`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${organization.secret}`,
        'content-type': 'application/scim+json',
      },
      body: JSON.stringify({
        schemas: [SCIM_URN.user],
        ...identifiers,
        displayName: 'Provisioned Person',
        name: { givenName: 'Provisioned', familyName: 'Person' },
        emails: [{ value: address, type: 'work', primary: true }],
      }),
    })
    const text = await response.text()
    expect(response.status, text).toBe(201)
    const id = (JSON.parse(text) as Json).id as string
    const claim = await db
      .selectFrom('scim_user_claims')
      .selectAll()
      .where('scim_user_id', '=', id)
      .executeTakeFirstOrThrow()
    return { id, claim, text, location: response.headers.get('location') }
  }
  async function asHistoricalClaim(claim: Awaited<ReturnType<typeof provision>>['claim']) {
    return db.transaction().execute(async (trx) => {
      await trx.deleteFrom('scim_user_claims').where('id', '=', claim.id).execute()
      return insertHistoricalScimClaim(trx, claim)
    })
  }
  async function representation(served: { url: string }, organization: Team, id: string) {
    const response = await fetch(`${served.url}/scim/v2/${organization.id}/Users/${id}`, {
      headers: { authorization: `Bearer ${organization.secret}` },
    })
    return response.text()
  }
  function nativeTeamPost(
    served: { url: string },
    path: string,
    cookie: string,
    body: Json,
    organizationId?: string,
  ) {
    return fetch(`${served.url}/api/auth/organization/${path}`, {
      method: 'POST',
      headers: {
        origin,
        cookie,
        'content-type': 'application/json',
        ...(organizationId && { 'x-expected-organization-id': organizationId }),
      },
      body: JSON.stringify(body),
    })
  }
  async function accept(served: { url: string }, cookie: string, invitationId: string) {
    const response = await nativeTeamPost(served, 'accept-invitation', cookie, { invitationId })
    const text = await response.text()
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
    return { status: response.status, body: body as Json }
  }

  function confirmReadmission(
    served: { url: string },
    cookie: string,
    organizationId: string,
    scimUserId: string,
    headers: Record<string, string> = {},
  ) {
    return fetch(`${served.url}/api/auth/organization/complete-scim-readmission`, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ organizationId, scimUserId }),
    })
  }
  /** An invitation sent from the app by an owner or administrator. */
  async function appInvitation(organization: Team, userId: string, email: string, extra = {}) {
    const { sessionId } = await signIn(userId, organization.id)
    return manageInvitation(
      db,
      { userId, sessionId, activeOrganizationId: organization.id },
      { organizationId: organization.id, email, ...extra },
      { reserve: reserveInvitation, enqueue: enqueueInvitation },
    )
  }
  async function removeInviter(
    served: Served,
    organization: Team,
    ownerCookie: string,
    inviterId: string,
  ) {
    const { id } = await db
      .selectFrom('auth.member')
      .select('id')
      .where('organizationId', '=', organization.id)
      .where('userId', '=', inviterId)
      .executeTakeFirstOrThrow()
    return nativeTeamPost(
      served,
      'remove-member',
      ownerCookie,
      { organizationId: organization.id, memberIdOrEmail: id },
      organization.id,
    )
  }

  // Everything an acceptance may write in one organization.
  async function snapshot(organizationId: string) {
    const [entries, claims, members, invitations, events] = await Promise.all([
      db
        .selectFrom('scim_users')
        .selectAll()
        .where('organization_id', '=', organizationId)
        .orderBy('id')
        .execute(),
      db
        .selectFrom('scim_user_claims')
        .selectAll()
        .where('organization_id', '=', organizationId)
        .orderBy('id')
        .execute(),
      db
        .selectFrom('auth.member')
        .select(['id', 'userId', 'role'])
        .where('organizationId', '=', organizationId)
        .orderBy('id')
        .execute(),
      db
        .selectFrom('auth.invitation')
        .select(['id', 'email', 'role', 'status', 'expiresAt', 'inviterId'])
        .where('organizationId', '=', organizationId)
        .orderBy('id')
        .execute(),
      db
        .selectFrom('audit_events')
        .select([
          'action',
          'actor_type',
          'actor_id',
          'credential_type',
          'credential_id',
          'target_type',
          'target_id',
          'details',
        ])
        .where('organization_id', '=', organizationId)
        .orderBy('id')
        .execute(),
    ])
    return { entries, claims, members, invitations, events }
  }
  async function invitationMail(organizationId: string) {
    const [deliveries, reservations, jobs] = await Promise.all([
      db
        .selectFrom('invitation_deliveries as delivery')
        .innerJoin('auth.invitation as invitation', 'invitation.id', 'delivery.invitation_id')
        .selectAll('delivery')
        .where('invitation.organizationId', '=', organizationId)
        .orderBy('delivery.invitation_id')
        .execute(),
      db
        .selectFrom('invitation_email_requests')
        .selectAll()
        .where('organization_id', '=', organizationId)
        .orderBy('requested_at')
        .execute(),
      sql<{ data: { invitationId: string; generation: number } }>`
        SELECT job.data
        FROM pgboss.job AS job
        INNER JOIN auth.invitation AS invitation ON invitation.id::text = job.data->>'invitationId'
        WHERE invitation."organizationId" = ${organizationId} AND job.name = ${INVITATION_EMAIL_JOB}
        ORDER BY job.created_on, job.id
      `.execute(db),
    ])
    return { deliveries, reservations, jobs: jobs.rows.map(({ data }) => data) }
  }
  // Accounts, sign-in methods, verifications and personal organizations, byte for byte.
  async function identities() {
    const rows: string[][] = []
    for (const table of [
      'auth."user"',
      'auth.account',
      'auth.verification',
      'personal_organizations',
    ])
      rows.push(
        (
          await sql<{
            row: string
          }>`SELECT to_jsonb(t)::text AS row FROM ${sql.raw(table)} t ORDER BY 1`.execute(db)
        ).rows.map(({ row }) => row),
      )
    return rows
  }
  const claimed = <T extends { action: string }>(events: T[]) =>
    events.filter((event) => event.action === 'scim_user.claimed')
  /** Waits until another backend waits on a lock that pid holds. */
  async function blockedBy(pid: number) {
    let waiters: number[] = []
    await vi.waitFor(
      async () => {
        const { rows } = await owned.pool.query<{ pid: number }>(
          `SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))`,
          [pid],
        )
        waiters = rows.map((row) => row.pid)
        expect(waiters).not.toHaveLength(0)
      },
      { timeout: 10_000, interval: 20 },
    )
    return waiters
  }

  /** Mailbox and own-account proof: only the signed-in, verified addressee completes. */
  async function verifyCompletion(served: Served, historical = false) {
    const organization = await team()
    const address = `Pat.${unique()}@Example.com`
    const { id, claim: issuedClaim, text } = await provision(served, organization, address)
    expect(issuedClaim).toMatchObject({
      purpose: 'invitation',
      completed_at: null,
      invalidated_at: null,
    })
    const claim = historical ? await asHistoricalClaim(issuedClaim) : issuedClaim
    const invitationId = claim.invitation_id as string
    expect(invitationId).toEqual(expect.any(String))
    const pat = await person(address.toLowerCase())
    const before = await snapshot(organization.id)
    // Another verified account cannot accept, whoever signs in.
    const other = await signIn(await person(`other-${unique()}@example.com`))
    expect((await accept(served, other.cookie, invitationId)).status).toBe(403)
    expect(await snapshot(organization.id), 'a refused acceptance writes nothing').toEqual(before)
    const accounts = await identities()
    const { cookie, sessionId } = await signIn(pat)
    const answer = await accept(served, cookie, invitationId)
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    const after = await snapshot(organization.id)
    const member = after.members.find((row) => row.userId === pat)
    expect(member?.role).toBe('member')
    expect(after.members).toHaveLength(before.members.length + 1)
    expect(answer.body.member).toMatchObject({ id: member?.id, userId: pat, role: 'member' })
    // The entry is linked to the account and its new membership; nothing else in it changes.
    const entry = after.entries.find((row) => row.id === id)
    expect(entry).toMatchObject({ linked_user_id: pat, linked_member_id: member?.id })
    expect({ ...entry, linked_user_id: null, linked_member_id: null }).toEqual(
      before.entries.find((row) => row.id === id),
    )
    const completed = after.claims.find((row) => row.id === claim.id)
    expect(completed?.completed_at).toBeInstanceOf(Date)
    expect({ ...completed, completed_at: null }).toEqual(claim)
    expect(after.invitations.find((row) => row.id === invitationId)?.status).toBe('accepted')
    // One acceptance event and one claim event, both the person's session, no details.
    const by = { actor_type: 'user', actor_id: pat, credential_type: 'session' }
    expect(after.events.slice(before.events.length)).toEqual([
      {
        action: 'membership.accepted',
        ...by,
        credential_id: sessionId,
        target_type: 'invitation',
        target_id: invitationId,
        details: {},
      },
      {
        action: 'scim_user.claimed',
        ...by,
        credential_id: sessionId,
        target_type: 'scim_user',
        target_id: id,
        details: {},
      },
    ])
    // No profile, address, verification or sign-in method of any account changed.
    expect(await identities()).toEqual(accounts)
    // The SCIM representation is unchanged: linking is not exposed to the provider.
    expect(await representation(served, organization, id)).toBe(text)
  }

  /** An existing same-email personal account proves itself in its own session. */
  async function verifySameEmail(served: Served) {
    const organization = await team()
    const held = `Sam.${unique()}@Example.com`
    const fresh = `Kim.${unique()}@Example.com`
    const sam = await person(held.toLowerCase())
    const personal = await db
      .selectFrom('personal_organizations')
      .selectAll()
      .where('user_id', '=', sam)
      .executeTakeFirstOrThrow()
    // The create answers alike whether or not the address has an account.
    const withAccount = await provision(served, organization, held)
    const without = await provision(served, organization, fresh)
    const neutral = (created: Awaited<ReturnType<typeof provision>>, address: string) =>
      created.text
        .replaceAll(created.id, 'ID')
        .replaceAll(address, 'ADDRESS')
        .replace(/"userName":"[^"]+"/, '"userName":"NAME"')
        .replace(/"(created|lastModified)":"[^"]+"/g, '"$1":"TIME"')
    expect(neutral(withAccount, held)).toBe(neutral(without, fresh))
    const invitations = (await snapshot(organization.id)).invitations
    const shape = (invitationId: string | null) => {
      const row = invitations.find((invitation) => invitation.id === invitationId)
      return { status: row?.status, inviterId: row?.inviterId }
    }
    expect(shape(withAccount.claim.invitation_id)).toEqual(shape(without.claim.invitation_id))
    expect(shape(withAccount.claim.invitation_id)).toEqual({
      status: 'pending',
      inviterId: organization.people.owner,
    })
    // An unverified account with its address has not proven the mailbox.
    const unproven = `Lee.${unique()}@example.com`
    const lee = await account(unproven, false)
    const leeClaim = await provision(served, organization, unproven)
    const before = await snapshot(organization.id)
    const leeAnswer = await accept(
      served,
      (await signIn(lee)).cookie,
      leeClaim.claim.invitation_id as string,
    )
    expect(leeAnswer.status).toBe(403)
    expect(await snapshot(organization.id)).toEqual(before)
    // Sam completes in Sam's own session: the existing account is linked, no other.
    const accounts = await identities()
    const answer = await accept(
      served,
      (await signIn(sam)).cookie,
      withAccount.claim.invitation_id as string,
    )
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    const after = await snapshot(organization.id)
    expect(after.entries.find((row) => row.id === withAccount.id)?.linked_user_id).toBe(sam)
    expect(claimed(after.events).map((event) => event.target_id)).toEqual([withAccount.id])
    expect(await identities()).toEqual(accounts)
    expect(
      await db
        .selectFrom('auth.user')
        .select('id')
        .where('email', '=', held.toLowerCase())
        .execute(),
    ).toEqual([{ id: sam }])
    expect(
      await db
        .selectFrom('personal_organizations')
        .selectAll()
        .where('user_id', '=', sam)
        .executeTakeFirstOrThrow(),
    ).toEqual(personal)
    // The other entries stay unlinked.
    for (const entry of after.entries.filter((row) => row.id !== withAccount.id))
      expect(entry.linked_user_id).toBeNull()
  }

  /** An expired invitation admits nobody and completes nothing, as any expired invitation. */
  async function verifyExpiredInvitation(served: Served) {
    const organization = await team()
    const address = `Expired.${unique()}@example.com`
    const { claim } = await provision(served, organization, address)
    const invitationId = claim.invitation_id as string
    const ordinaryAddress = `ordinary-${unique()}@example.com`
    const ordinary = await appInvitation(organization, organization.people.admin, ordinaryAddress)
    // Both are 48 hours old.
    for (const id of [invitationId, ordinary.id])
      await sql`UPDATE auth.invitation SET "createdAt" = now() - interval '49 hours',
        "expiresAt" = now() - interval '1 hour' WHERE id = ${id}`.execute(db)
    await sql`UPDATE scim_user_claims SET created_at = now() - interval '49 hours',
      expires_at = now() - interval '1 hour' WHERE id = ${claim.id}`.execute(db)
    const pat = await person(address)
    const before = await snapshot(organization.id)
    const answer = await accept(served, (await signIn(pat)).cookie, invitationId)
    expect(answer.status).not.toBe(200)
    expect(await snapshot(organization.id), 'nothing is admitted or completed').toEqual(before)
    // The same answer as an ordinary expired invitation.
    const control = await accept(
      served,
      (await signIn(await person(ordinaryAddress))).cookie,
      ordinary.id,
    )
    expect(answer).toEqual(control)
    // An invitation and claim that expire while the acceptance waits for the organization
    // lock: the locked recheck refuses, and both expiries are judged at one instant.
    const late = `Late.${unique()}@example.com`
    const lateClaim = (await provision(served, organization, late)).claim
    const latePerson = await person(late)
    const { cookie } = await signIn(latePerson)
    const lateBefore = await snapshot(organization.id)
    const holder = await owned.pool.connect()
    let lateAnswer: ReturnType<typeof accept> | undefined
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT id FROM auth.organization WHERE id = $1 FOR UPDATE', [
        organization.id,
      ])
      const pid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
        ?.pid as number
      const expiry = (
        await owned.pool.query<{ at: Date }>(
          `UPDATE auth.invitation SET "expiresAt" = clock_timestamp() + interval '2 seconds'
            WHERE id = $1 RETURNING "expiresAt" AS at`,
          [lateClaim.invitation_id],
        )
      ).rows[0]?.at as Date
      await owned.pool.query('UPDATE scim_user_claims SET expires_at = $2 WHERE id = $1', [
        lateClaim.id,
        expiry,
      ])
      lateAnswer = accept(served, cookie, lateClaim.invitation_id as string)
      await blockedBy(pid)
      await vi.waitFor(
        async () => {
          const { rows } = await holder.query<{ lapsed: boolean }>(
            'SELECT clock_timestamp() > $1 AS lapsed',
            [expiry],
          )
          expect(rows[0]?.lapsed).toBe(true)
        },
        { timeout: 10_000, interval: 50 },
      )
      await holder.query('COMMIT')
    } finally {
      await holder.query('ROLLBACK')
      holder.release()
    }
    expect(await lateAnswer).toEqual({ status: 403, body: denied })
    expect(await snapshot(organization.id)).toEqual({
      ...lateBefore,
      invitations: lateBefore.invitations.map((row) =>
        row.id === lateClaim.invitation_id ? { ...row, expiresAt: expect.any(Date) } : row,
      ),
      claims: lateBefore.claims.map((row) =>
        row.id === lateClaim.id ? { ...row, expires_at: expect.any(Date) } : row,
      ),
    })
  }

  /**
   * An expired claim whose invitation an administrator resent (extended) or replaced: the
   * invitation admits the person as an ordinary acceptance, and the claim is not completed.
   */
  async function verifyExpiredClaim(served: Served) {
    const organization = await team()
    const reserve: ReserveInvitationEmail = (trx, input, now) =>
      reserveInvitationEmailBudget(trx, input, roomy, now)
    const resend = async (invitationId: string, email: string) => {
      const { sessionId } = await signIn(organization.people.owner, organization.id)
      return manageInvitation(
        db,
        { userId: organization.people.owner, sessionId, activeOrganizationId: organization.id },
        {
          organizationId: organization.id,
          email,
          resend: true,
          invitationId,
          expectedGeneration: 1,
          requestId: randomUUID(),
        },
        { reserve },
      )
    }
    const ageClaim = (id: string) =>
      sql`UPDATE scim_user_claims SET created_at = now() - interval '49 hours',
        expires_at = now() - interval '1 hour' WHERE id = ${id}`.execute(db)
    for (const variant of ['extended', 'replaced'] as const) {
      const address = `Resent.${unique()}@example.com`
      const { id, claim } = await provision(served, organization, address)
      const original = claim.invitation_id as string
      let accepted = original
      if (variant === 'extended') {
        // Past the resend cooldown; the resend gives the invitation 48 more hours.
        await sql`UPDATE invitation_deliveries SET generation_started_at = now() - interval '2 minutes',
          updated_at = now() - interval '2 minutes' WHERE invitation_id = ${original}`.execute(db)
        expect((await resend(original, address)).id).toBe(original)
        await ageClaim(claim.id)
      } else {
        // Both expired; the resend replaces the invitation.
        await sql`UPDATE auth.invitation SET "createdAt" = now() - interval '49 hours',
          "expiresAt" = now() - interval '1 hour' WHERE id = ${original}`.execute(db)
        await ageClaim(claim.id)
        accepted = (await resend(original, address)).id
        expect(accepted).not.toBe(original)
      }
      const pat = await person(address)
      const before = await snapshot(organization.id)
      const answer = await accept(served, (await signIn(pat)).cookie, accepted)
      expect(answer.status, `${variant}: ${JSON.stringify(answer.body)}`).toBe(200)
      const after = await snapshot(organization.id)
      expect(after.members.filter((row) => row.userId === pat)).toHaveLength(1)
      // The claim and its entry are untouched; only the acceptance is recorded.
      expect(
        after.claims.find((row) => row.id === claim.id),
        variant,
      ).toEqual(before.claims.find((row) => row.id === claim.id))
      expect(after.entries.find((row) => row.id === id)).toEqual(
        before.entries.find((row) => row.id === id),
      )
      expect(after.events.slice(before.events.length).map((event) => event.action)).toEqual([
        'membership.accepted',
      ])
    }
  }

  /**
   * An account that another live entry of the connection still links (its membership was
   * removed, the link kept) is admitted by a new entry's invitation without a second link.
   */
  async function verifyLinkedElsewhere(served: Served) {
    const organization = await team()
    const mailbox = `returning-${unique()}@example.com`
    const first = await provision(served, organization, mailbox)
    const pat = await person(mailbox)
    expect(
      (await accept(served, (await signIn(pat)).cookie, first.claim.invitation_id as string))
        .status,
    ).toBe(200)
    await db
      .deleteFrom('auth.member')
      .where('organizationId', '=', organization.id)
      .where('userId', '=', pat)
      .execute()
    const second = await provision(served, organization, mailbox)
    expect(second.claim.invitation_id).toEqual(expect.any(String))
    const before = await snapshot(organization.id)
    const answer = await accept(
      served,
      (await signIn(pat)).cookie,
      second.claim.invitation_id as string,
    )
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    const after = await snapshot(organization.id)
    expect(after.members.filter((row) => row.userId === pat)).toHaveLength(1)
    expect(after.entries.find((row) => row.id === first.id)?.linked_user_id).toBe(pat)
    expect(after.entries.find((row) => row.id === second.id)).toEqual(
      before.entries.find((row) => row.id === second.id),
    )
    expect(after.claims.find((row) => row.id === second.claim.id)).toEqual(
      before.claims.find((row) => row.id === second.claim.id),
    )
    expect(claimed(after.events).map((event) => event.target_id)).toEqual([first.id])
  }

  /** A SCIM-issued invitation never clears a live blocker of either authority. */
  async function verifyTombstones(served: Served) {
    type Block = {
      user_id?: string | null
      identity_email?: string | null
      source: 'local' | 'scim'
      kind: 'suspension' | 'removal'
      connection_id?: string | null
      scim_user_id?: string | null
      cleared_at?: Date | null
      organization_id?: string
    }
    type Context = {
      organization: Team
      pat: string
      mailbox: string
      entry: string
      claim: string
      connection: string
      other: string
    }
    // A blocker also refuses where the claim itself would not be completed: an expired claim
    // whose invitation an administrator resent, or an account another entry already links.
    const expiredClaim = async ({ claim }: Context) => {
      await sql`UPDATE scim_user_claims SET created_at = now() - interval '49 hours',
        expires_at = now() - interval '1 hour' WHERE id = ${claim}`.execute(db)
    }
    const linkedElsewhere = async ({ organization, pat }: Context) => {
      const response = await fetch(`${served.url}/scim/v2/${organization.id}/Users`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${organization.secret}`,
          'content-type': 'application/scim+json',
        },
        body: JSON.stringify({ schemas: [SCIM_URN.user], userName: `former-${unique()}` }),
      })
      const { id } = (await response.json()) as { id: string }
      await db.updateTable('scim_users').set({ linked_user_id: pat }).where('id', '=', id).execute()
    }
    const cases: [string, boolean, (ctx: Context) => Block, ((ctx: Context) => Promise<void>)?][] =
      [
        [
          'local removal of the account',
          true,
          ({ pat }) => ({ user_id: pat, source: 'local', kind: 'removal' }),
        ],
        [
          'local suspension of the mailbox',
          true,
          ({ mailbox }) => ({ identity_email: mailbox, source: 'local', kind: 'suspension' }),
        ],
        [
          'SCIM suspension of the account',
          true,
          ({ pat, connection, entry }) => ({
            user_id: pat,
            source: 'scim',
            kind: 'suspension',
            connection_id: connection,
            scim_user_id: entry,
          }),
        ],
        [
          'SCIM removal of the mailbox',
          true,
          ({ mailbox, connection, entry }) => ({
            identity_email: mailbox,
            source: 'scim',
            kind: 'removal',
            connection_id: connection,
            scim_user_id: entry,
          }),
        ],
        [
          'local removal of the account, with an expired claim',
          true,
          ({ pat }) => ({ user_id: pat, source: 'local', kind: 'removal' }),
          expiredClaim,
        ],
        [
          'SCIM suspension of the mailbox, for an account another entry links',
          true,
          ({ mailbox, connection, entry }) => ({
            identity_email: mailbox,
            source: 'scim',
            kind: 'suspension',
            connection_id: connection,
            scim_user_id: entry,
          }),
          linkedElsewhere,
        ],
        // Controls: a cleared blocker and another team's blocker do not refuse.
        [
          'a cleared local removal',
          false,
          ({ pat }) => ({ user_id: pat, source: 'local', kind: 'removal', cleared_at: new Date() }),
        ],
        [
          "another team's local removal",
          false,
          ({ pat, other }) => ({
            user_id: pat,
            source: 'local',
            kind: 'removal',
            organization_id: other,
          }),
        ],
      ]
    const elsewhere = await team()
    for (const [name, refused, block, setup] of cases) {
      const organization = await team()
      const mailbox = `blocked-${unique()}@example.com`
      const { id, claim } = await provision(served, organization, mailbox)
      const pat = await person(mailbox)
      const context: Context = {
        organization,
        pat,
        mailbox,
        entry: id,
        claim: claim.id,
        connection: claim.connection_id,
        other: elsewhere.id,
      }
      await setup?.(context)
      await db
        .insertInto('scim_membership_blocks')
        .values({ organization_id: organization.id, ...block(context) })
        .execute()
      const before = await snapshot(organization.id)
      const answer = await accept(served, (await signIn(pat)).cookie, claim.invitation_id as string)
      if (refused) {
        expect(answer, name).toEqual({ status: 403, body: denied })
        expect(await snapshot(organization.id), name).toEqual(before)
      } else {
        expect(answer.status, name).toBe(200)
        expect(claimed((await snapshot(organization.id)).events), name).toHaveLength(1)
      }
    }
  }

  /** Repeated and concurrent acceptances complete once. */
  async function verifyReplay(served: Served) {
    const once = async (organization: Team, id: string, pat: string) => {
      const after = await snapshot(organization.id)
      expect(claimed(after.events), 'one claim event').toHaveLength(1)
      expect(
        after.entries.filter((row) => row.linked_user_id === pat).map((row) => row.id),
      ).toEqual([id])
      expect(after.claims.filter((row) => row.completed_at !== null)).toHaveLength(1)
      expect(
        after.members.filter((row) => row.userId === pat),
        'one membership',
      ).toHaveLength(1)
      expect(after.events.filter((event) => event.action === 'membership.accepted')).toHaveLength(1)
    }
    // One after another, from the same and from a second session.
    {
      const organization = await team()
      const mailbox = `replay-${unique()}@example.com`
      const { id, claim } = await provision(served, organization, mailbox)
      const pat = await person(mailbox)
      const [first, second] = [await signIn(pat), await signIn(pat)]
      const invitation = claim.invitation_id as string
      expect((await accept(served, first.cookie, invitation)).status).toBe(200)
      expect((await accept(served, first.cookie, invitation)).status).not.toBe(200)
      expect((await accept(served, second.cookie, invitation)).status).not.toBe(200)
      await once(organization, id, pat)
    }
    // At once, over two HTTP connections.
    {
      const organization = await team()
      const mailbox = `replay-${unique()}@example.com`
      const { id, claim } = await provision(served, organization, mailbox)
      const pat = await person(mailbox)
      const [first, second] = [await signIn(pat), await signIn(pat)]
      const answers = await Promise.all(
        [first, second].map((session) =>
          accept(served, session.cookie, claim.invitation_id as string),
        ),
      )
      expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1)
      await once(organization, id, pat)
    }
    // At once, through the trusted server API, which has no HTTP recipient fence.
    {
      const organization = await team()
      const mailbox = `replay-${unique()}@example.com`
      const { id, claim } = await provision(served, organization, mailbox)
      const pat = await person(mailbox)
      const [first, second] = [await signIn(pat), await signIn(pat)]
      const outcomes = await Promise.allSettled(
        [first, second].map((session) =>
          served.auth.api.acceptInvitation({
            body: { invitationId: claim.invitation_id as string },
            headers: new Headers({ cookie: session.cookie }),
          }),
        ),
      )
      await once(organization, id, pat)
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    }
  }

  /** Claims without an invitation are never completed, whichever invitation is accepted. */
  async function verifyUntouched(served: Served) {
    const organization = await team()
    // Another administrator's invitation holds the address.
    const adminAddress = `admin-held-${unique()}@example.com`
    const adminInvitation = await appInvitation(
      organization,
      organization.people.admin,
      adminAddress,
    )
    const invitationsBefore = (await snapshot(organization.id)).invitations
    const mailBefore = await invitationMail(organization.id)
    const held = await provision(served, organization, adminAddress)
    expect(held.claim).toMatchObject({ invitation_id: null, purpose: 'sso_enrollment' })
    expect((await snapshot(organization.id)).invitations).toEqual(invitationsBefore)
    expect(await invitationMail(organization.id)).toEqual(mailBefore)
    expect(await representation(served, organization, held.id)).toBe(held.text)
    // Exact invitation matching also protects unclassified historical claims.
    await asHistoricalClaim(held.claim)
    // Another entry's claim holds the owner's invitation.
    const sharedAddress = `shared-${unique()}@example.com`
    const first = await provision(served, organization, sharedAddress)
    const second = await provision(served, organization, sharedAddress)
    expect(second.claim).toMatchObject({ invitation_id: null, purpose: 'sso_enrollment' })
    // An existing member's address.
    const memberClaim = await provision(served, organization, organization.memberEmail)
    expect(memberClaim.claim).toMatchObject({ invitation_id: null, purpose: 'sso_enrollment' })
    const nullClaims = [held, second, memberClaim]
    const before = await snapshot(organization.id)
    const heldPerson = await person(adminAddress)
    expect(
      (await accept(served, (await signIn(heldPerson)).cookie, adminInvitation.id)).status,
    ).toBe(200)
    const sharedPerson = await person(sharedAddress)
    expect(
      (
        await accept(
          served,
          (
            await signIn(sharedPerson)
          ).cookie,
          first.claim.invitation_id as string,
        )
      ).status,
    ).toBe(200)
    const after = await snapshot(organization.id)
    expect(after.members.map((row) => row.userId)).toEqual(
      expect.arrayContaining([heldPerson, sharedPerson]),
    )
    for (const { id, claim } of nullClaims) {
      expect(after.claims.find((row) => row.id === claim.id)).toEqual(
        before.claims.find((row) => row.id === claim.id),
      )
      expect(after.entries.find((row) => row.id === id)).toEqual(
        before.entries.find((row) => row.id === id),
      )
    }
    // Only the entry whose claim the accepted invitation carries is completed.
    expect(claimed(after.events).map((event) => event.target_id)).toEqual([first.id])
  }

  /** A failure after the completion rolls the claim, link, membership and events back. */
  async function verifyAtomicity(served: Served) {
    const organization = await team()
    const mailbox = `refuse-session-${unique()}@example.com`
    const { claim } = await provision(served, organization, mailbox)
    const pat = await person(mailbox)
    const before = await snapshot(organization.id)
    const answer = await accept(served, (await signIn(pat)).cookie, claim.invitation_id as string)
    expect(answer.status).toBe(500)
    expect(await snapshot(organization.id), 'nothing survives the failed acceptance').toEqual(
      before,
    )
  }

  /**
   * The addressee is rechecked after the acceptance's locks: an account whose address changes
   * while it waits is no longer the invitation's recipient, though Better Auth's own check saw
   * the old address before the wait.
   */
  async function verifyAddressee(served: Served, source: 'app' | 'scim') {
    const organization = await team()
    const mailbox = `moving-${unique()}@example.com`
    const invitationId =
      source === 'scim'
        ? (await provision(served, organization, mailbox)).claim.invitation_id
        : (await appInvitation(organization, organization.people.owner, mailbox)).id
    if (!invitationId) throw new Error('Expected an invitation')
    const pat = await person(mailbox)
    const { cookie } = await signIn(pat)
    const before = await snapshot(organization.id)
    const contender = await owned.pool.connect()
    let answer: ReturnType<typeof accept> | undefined
    try {
      await contender.query('BEGIN')
      await contender.query('SELECT 1 FROM auth."user" WHERE id = $1 FOR UPDATE', [pat])
      const pid = (await contender.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
        ?.pid as number
      answer = accept(served, cookie, invitationId)
      await blockedBy(pid)
      await contender.query('UPDATE auth."user" SET email = $2 WHERE id = $1', [
        pat,
        `moved-${unique()}@example.com`,
      ])
      await contender.query('COMMIT')
    } finally {
      await contender.query('ROLLBACK')
      contender.release()
    }
    expect(await answer).toEqual({ status: 403, body: denied })
    expect(await snapshot(organization.id)).toEqual(before)
  }

  /**
   * Lock order: a SCIM writer that takes the organization lock first and then the entry and
   * the claim, while the acceptance runs as one step, must neither deadlock nor fail.
   */
  async function verifyLockOrder(served: Served) {
    const organization = await team()
    const mailbox = `ordered-${unique()}@example.com`
    const { id, claim } = await provision(served, organization, mailbox)
    const pat = await person(mailbox)
    const { cookie } = await signIn(pat)
    const contender = await owned.pool.connect()
    let answer: ReturnType<typeof accept> | undefined
    let failure: unknown
    try {
      await contender.query('BEGIN')
      await contender.query('SELECT id FROM auth.organization WHERE id = $1 FOR UPDATE', [
        organization.id,
      ])
      const pid = (await contender.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
        ?.pid as number
      answer = accept(served, cookie, claim.invitation_id as string)
      await blockedBy(pid)
      try {
        await contender.query('SELECT id FROM scim_users WHERE id = $1 FOR UPDATE', [id])
        await contender.query('SELECT id FROM scim_user_claims WHERE id = $1 FOR UPDATE', [
          claim.id,
        ])
        await contender.query(
          "UPDATE scim_users SET display_name = 'Renamed while accepting' WHERE id = $1",
          [id],
        )
        await contender.query('COMMIT')
      } catch (error) {
        failure = error
      }
    } finally {
      await contender.query('ROLLBACK')
      contender.release()
    }
    expect(failure, 'the organization-first writer completes').toBeUndefined()
    expect((await answer)?.status).toBe(200)
    const after = await snapshot(organization.id)
    expect(after.entries.find((row) => row.id === id)).toMatchObject({
      display_name: 'Renamed while accepting',
      linked_user_id: pat,
    })
    expect(claimed(after.events)).toHaveLength(1)
  }

  const verifiers = {
    completion: verifyCompletion,
    sameEmail: verifySameEmail,
    expiredInvitation: verifyExpiredInvitation,
    expiredClaim: verifyExpiredClaim,
    tombstones: verifyTombstones,
    linkedElsewhere: verifyLinkedElsewhere,
    replay: verifyReplay,
    untouched: verifyUntouched,
    atomicity: verifyAtomicity,
    // An ordinary invitation isolates the native recheck from the SCIM claim's mailbox check.
    addressee: (served: Served) => verifyAddressee(served, 'app'),
    lockOrder: verifyLockOrder,
  }

  it('takes its completion rules from docs/scim.md', () => {
    for (const sentence of [
      'Claim completion rides on the existing acceptance of the invitation the create bound to the claim',
      'An existing same-email personal account accepts the same way, in its own session, and nothing else links it',
      'After the organization and invitation locks, acceptance locks the claim and then its entry.',
      'A SCIM-issued invitation never clears an admission blocker',
      'the entry is linked to the account and that membership, the claim is marked completed and `scim_user.claimed` is recorded; all of it commits or rolls back together.',
      'A second or concurrent acceptance of the invitation is refused as before, so a claim completes once.',
      'An expired invitation admits nobody and completes nothing.',
      'an expired claim is then never completed, while its still-valid invitation admits the person as an ordinary acceptance',
      'Claims without an invitation expire after 48 hours without renewal',
      "No address is marked verified, and neither the account's profile, address or sign-in methods nor the entry's provisioned profile or timestamps change.",
      '| Claim completion through invitation acceptance | User creation and claim intent | Existing invitation acceptance; no new operation/tool/command | Resource test flag only |',
    ])
      expect(says(sentence), sentence).toBe(true)
  })

  it('orders the SSO claim steps and keeps the explicit flow hard-off until release', () => {
    const plan = design.split('## Ordered implementation plan')[1]?.split('\n## ')[0] ?? ''
    const steps = [
      'Claim purpose and migration',
      'SCIM-to-SSO provider binding',
      'Explicit OIDC claim attachment',
      'OIDC claim conflict and replay acceptance',
      'Invitation-free claim renewal',
      'Directory claim browser controls',
      'OIDC directory claim release',
      'SAML directory claim release',
    ]
    let previous = -1
    for (const step of steps) {
      const index = plan.indexOf(`| ${step} |`)
      expect(index, step).toBeGreaterThan(previous)
      previous = index
      const [row = ''] = plan.slice(index).split('\n', 1)
      const flag = row.split(' | ')[3]
      if (step === 'OIDC directory claim release')
        expect(flag).toContain('requires SCIM on, OIDC on and explicit owner binding')
      else if (step === 'SAML directory claim release')
        expect(flag).toContain('requires SCIM on, SAML on and explicit owner binding')
      else expect(flag, step).toMatch(/^Explicit SSO claim flow hard-off/)
    }
    for (const sentence of [
      'Owner, admin and legacy compound roles are ineligible.',
      'The supplied ID never breaks a tie.',
      'Neither occupied-address creation nor renewal queues mail or spends invitation budget.',
      'Turning SCIM off refuses claim start, renewal and completion without doing an ordinary self-link.',
    ])
      expect(says(sentence), sentence).toBe(true)
  })

  it('documents the explicit SSO claim eligibility, side effects and switch rules', () => {
    for (const sentence of [
      'Implicit SCIM claim completion through ordinary OIDC self-link must be hard-off in production before any deployment.',
      'The member can omit `scimUserId` when the proven mailbox identifies exactly one eligible claim in the bound connection.',
      'Require the ID only to disambiguate the intended entry.',
      'Attachment creates no child membership and writes no child journal entry.',
      'That write records `scim_membership.added` in the child journal in the same transaction as the roster addition.',
      'Ordinary SSO continues under its own policy.',
      'Turning the bound SSO protocol off refuses claim start, renewal and completion with `404 sso_disabled`, even if SCIM and the other protocol are on.',
    ])
      expect(says(sentence), sentence).toBe(true)
  })

  it('documents issuance-time re-admission eligibility and support recovery', () => {
    for (const sentence of [
      'Retained-member re-admission eligibility is decided at claim issuance.',
      'Support recovery is to retire the still-unlinked SCIM User and reprovision it with the eligible identity to issue a new claim.',
    ])
      expect(says(sentence), sentence).toBe(true)
  })

  it('requires the persisted admission revision for later SSO claim fences', () => {
    for (const sentence of [
      'Capture the database `admission_revision` at ceremony start and compare it under lock at staging, confirmation and renewal.',
      'The persisted revision fences changes that a JavaScript-normalized mailbox comparison can miss, including an off/on cycle.',
    ])
      expect(says(sentence), sentence).toBe(true)
  })

  it("completes a SCIM-issued invitation's claim on acceptance by its addressee", async () =>
    verifyCompletion(await instance()))
  it('completes an unclassified claim on acceptance of its exact invitation', async () =>
    verifyCompletion(await instance(), true))
  it('lets an existing same-email account prove itself, without disclosing it', async () =>
    verifySameEmail(await instance()))
  it(
    'admits nobody and completes nothing with an expired invitation',
    async () => verifyExpiredInvitation(await instance()),
    30_000,
  )
  it('admits through a resent invitation without completing an expired claim', async () =>
    verifyExpiredClaim(await instance()))
  it('refuses admission while a local or SCIM blocker exists', async () =>
    verifyTombstones(await instance()))

  async function rehireFixture(
    served: Served,
    replacementIdentifiers?: { userName: string; externalId?: string },
  ) {
    const organization = await team()
    const mailbox = `rehire-${unique()}@example.com`
    const account = await person(mailbox)
    const identifiers = { userName: `rehire-${unique()}`, externalId: unique() }
    const first = await provision(served, organization, mailbox, identifiers)
    const firstLogin = await signIn(account)
    expect(
      (await accept(served, firstLogin.cookie, first.claim.invitation_id as string)).status,
    ).toBe(200)
    const survivingSession = await signIn(account)
    const lifecycle = (method: 'DELETE' | 'PUT', id: string, body?: Json) =>
      fetch(`${served.url}/scim/v2/${organization.id}/Users/${id}`, {
        method,
        headers: {
          authorization: `Bearer ${organization.secret}`,
          'content-type': 'application/scim+json',
        },
        ...(body && { body: JSON.stringify(body) }),
      })
    expect((await lifecycle('DELETE', first.id)).status).toBe(204)
    const fresh = await provision(
      served,
      organization,
      mailbox,
      replacementIdentifiers ?? identifiers,
    )
    expect(fresh.id).not.toBe(first.id)
    expect(fresh.claim).toMatchObject({ invitation_id: null, completed_at: null })
    const blockers = () =>
      db
        .selectFrom('scim_membership_blocks')
        .selectAll()
        .where('organization_id', '=', organization.id)
        .orderBy('id')
        .execute()
    const confirm = (headers?: Record<string, string>) =>
      confirmReadmission(served, survivingSession.cookie, organization.id, fresh.id, headers)
    return {
      organization,
      mailbox,
      account,
      identifiers,
      first,
      fresh,
      firstLogin,
      survivingSession,
      lifecycle,
      blockers,
      confirm,
    }
  }

  it('readmits the same account to its retained membership by confirming the fresh claim', async () => {
    const served = await instance()
    const f = await rehireFixture(served)
    expect(f.fresh.claim.purpose).toBe('retained_member_readmission')
    const before = await snapshot(f.organization.id)
    expect(await f.blockers()).toEqual([
      expect.objectContaining({ user_id: f.account, scim_user_id: f.first.id, cleared_at: null }),
    ])
    expect(before.entries.find(({ id }) => id === f.fresh.id)?.linked_user_id).toBeNull()
    const selectTeam = () =>
      fetch(`${served.url}/api/auth/organization/set-active`, {
        method: 'POST',
        headers: { origin, cookie: f.survivingSession.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ organizationId: f.organization.id }),
      })
    expect((await selectTeam()).status).toBe(403)
    expect((await f.confirm({ origin: 'https://other.example' })).status).toBe(403)
    expect((await f.confirm({ authorization: 'Bearer rejected' })).status).toBe(403)

    const replies = await Promise.all([f.confirm(), f.confirm()])
    expect(replies.map(({ status }) => status).sort()).toEqual([204, 403])
    const after = await snapshot(f.organization.id)
    const member = before.members.find(({ userId }) => userId === f.account)
    expect(member?.role).toBe('member')
    expect(after.members).toEqual(before.members)
    expect(after.entries.find(({ id }) => id === f.first.id)).toEqual(
      before.entries.find(({ id }) => id === f.first.id),
    )
    expect(after.entries.find(({ id }) => id === f.fresh.id)).toMatchObject({
      linked_user_id: f.account,
      linked_member_id: member?.id,
    })
    expect(after.claims.find(({ id }) => id === f.fresh.claim.id)?.completed_at).toEqual(
      expect.any(Date),
    )
    expect(claimed(after.events).filter(({ target_id }) => target_id === f.fresh.id)).toEqual([
      expect.objectContaining({ actor_id: f.account, credential_type: 'session' }),
    ])
    expect(await f.blockers()).toEqual([
      expect.objectContaining({ scim_user_id: f.first.id, cleared_at: expect.any(Date) }),
    ])
    expect((await selectTeam()).status).toBe(200)
    expect(
      await db
        .selectFrom('auth.session')
        .select('id')
        .where('id', '=', f.firstLogin.sessionId)
        .execute(),
    ).toEqual([])

    // The new link is immediately governed by normal directory lifecycle writes.
    expect(
      (
        await f.lifecycle('PUT', f.fresh.id, {
          schemas: [SCIM_URN.user],
          ...f.identifiers,
          active: false,
        })
      ).status,
    ).toBe(200)
    expect(await f.blockers()).toContainEqual(
      expect.objectContaining({ scim_user_id: f.fresh.id, cleared_at: null }),
    )
  })

  it('readmits a retained member through an unclassified claim and a matching retired suspension', async () => {
    const f = await rehireFixture(await instance())
    const claim = await asHistoricalClaim(f.fresh.claim)
    expect((await f.confirm()).status).toBe(204)
    const after = await snapshot(f.organization.id)
    expect(after.claims.find(({ id }) => id === claim.id)).toMatchObject({
      purpose: null,
      completed_at: expect.any(Date),
    })
    expect(after.entries.find(({ id }) => id === f.fresh.id)?.linked_user_id).toBe(f.account)
    expect(await f.blockers()).toEqual([
      expect.objectContaining({ scim_user_id: f.first.id, cleared_at: expect.any(Date) }),
    ])
  })

  it('keeps issuance-time re-admission eligibility and lets support retire and reprovision', async () => {
    const served = await instance()
    const f = await rehireFixture(served, { userName: `different-${unique()}` })
    expect(f.fresh.claim.purpose).toBe('sso_enrollment')
    const updated = await f.lifecycle('PUT', f.fresh.id, {
      schemas: [SCIM_URN.user],
      ...f.identifiers,
      emails: [{ value: f.mailbox, type: 'work', primary: true }],
    })
    expect(updated.status).toBe(200)
    await updated.body?.cancel()
    const before = await snapshot(f.organization.id)
    const blocks = await f.blockers()
    expect(before.claims.find(({ id }) => id === f.fresh.claim.id)).toMatchObject({
      purpose: 'sso_enrollment',
      completed_at: null,
      invalidated_at: null,
    })
    const refused = await f.confirm()
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual(denied)
    expect(await snapshot(f.organization.id)).toEqual(before)
    expect(await f.blockers()).toEqual(blocks)

    expect((await f.lifecycle('DELETE', f.fresh.id)).status).toBe(204)
    const replacement = await provision(served, f.organization, f.mailbox, f.identifiers)
    expect(replacement.id).not.toBe(f.fresh.id)
    expect(replacement.claim).toMatchObject({
      purpose: 'retained_member_readmission',
      invitation_id: null,
      completed_at: null,
    })
    expect(
      (
        await confirmReadmission(
          served,
          f.survivingSession.cookie,
          f.organization.id,
          replacement.id,
        )
      ).status,
    ).toBe(204)
    const recovered = await snapshot(f.organization.id)
    expect(recovered.claims.find(({ id }) => id === f.fresh.claim.id)).toMatchObject({
      purpose: 'sso_enrollment',
      completed_at: null,
      invalidated_at: expect.any(Date),
    })
    expect(recovered.entries.find(({ id }) => id === replacement.id)).toMatchObject({
      linked_user_id: f.account,
    })
  })

  it.each(['local suspension', 'local removal', 'live SCIM suspension'] as const)(
    'keeps the original and fresh entries unchanged in the presence of %s',
    async (kind) => {
      const served = await instance()
      const f = await rehireFixture(served)
      await db
        .insertInto('scim_membership_blocks')
        .values({
          organization_id: f.organization.id,
          identity_email: f.mailbox,
          ...(kind === 'live SCIM suspension'
            ? {
                source: 'scim',
                kind: 'suspension',
                connection_id: f.fresh.claim.connection_id,
                scim_user_id: f.fresh.id,
              }
            : { source: 'local', kind: kind === 'local removal' ? 'removal' : 'suspension' }),
        })
        .execute()
      const before = await snapshot(f.organization.id)
      const blocks = await f.blockers()
      const refused = await f.confirm()
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual(denied)
      expect(await snapshot(f.organization.id)).toEqual(before)
      expect(await f.blockers()).toEqual(blocks)
    },
  )

  it('refuses re-admission by a different verified team member who now owns the mailbox', async () => {
    const served = await instance()
    const f = await rehireFixture(served)
    // Account deletion retains the retired decision keyed only to the mailbox.
    await db.deleteFrom('auth.user').where('id', '=', f.account).execute()
    const replacement = f.organization.people.member
    await db
      .updateTable('auth.user')
      .set({ email: f.mailbox })
      .where('id', '=', replacement)
      .execute()
    const session = await signIn(replacement)
    const before = await snapshot(f.organization.id)
    const blocks = await f.blockers()
    expect(blocks).toEqual([
      expect.objectContaining({ user_id: null, identity_email: f.mailbox, cleared_at: null }),
    ])
    const refused = await confirmReadmission(served, session.cookie, f.organization.id, f.fresh.id)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual(denied)
    expect(await snapshot(f.organization.id)).toEqual(before)
    expect(await f.blockers()).toEqual(blocks)
  })

  it('leaves a pending claim unusable until its User is active again', async () => {
    const served = await instance()
    const organization = await team()
    const address = `pending-${unique()}@example.com`
    const recipient = await person(address)
    const { cookie } = await signIn(recipient)
    const { id, claim } = await provision(served, organization, address)
    if (!claim.invitation_id) throw new Error('Expected a SCIM-issued invitation')
    const patch = (active: boolean) =>
      fetch(`${served.url}/scim/v2/${organization.id}/Users/${id}`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${organization.secret}`,
          'content-type': 'application/scim+json',
        },
        body: JSON.stringify({
          schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
          Operations: [{ op: 'replace', path: 'active', value: active }],
        }),
      })
    expect((await patch(false)).status).toBe(200)
    const before = await snapshot(organization.id)
    expect(await accept(served, cookie, claim.invitation_id)).toEqual({ status: 403, body: denied })
    expect(await snapshot(organization.id)).toEqual(before)
    expect((await patch(true)).status).toBe(200)
    expect((await accept(served, cookie, claim.invitation_id)).status).toBe(200)
    expect(
      await db
        .selectFrom('scim_users')
        .select('linked_user_id')
        .where('id', '=', id)
        .executeTakeFirst(),
    ).toEqual({ linked_user_id: recipient })
  })
  it('refuses an otherwise-pending SCIM invitation bound to a retired User', async () => {
    const served = await instance()
    const organization = await team()
    const mailbox = `retired-pending-${unique()}@example.com`
    const { id, claim } = await provision(served, organization, mailbox)
    const invitationId = claim.invitation_id
    if (!invitationId) throw new Error('Expected a SCIM-issued invitation')
    const { cookie, sessionId } = await signIn(await person(mailbox))

    // Current DELETE cancels the invitation and invalidates the claim. Leave both
    // pending here to exercise the retired-entry check independently of those writes.
    await db
      .updateTable('scim_users')
      .set({ active: false, retired_at: sql<Date>`clock_timestamp()` })
      .where('id', '=', id)
      .execute()
    const before = await snapshot(organization.id)
    expect(await accept(served, cookie, invitationId)).toEqual({ status: 403, body: denied })
    expect(await snapshot(organization.id)).toEqual(before)
    expect(
      await db
        .selectFrom('auth.session')
        .select('activeOrganizationId')
        .where('id', '=', sessionId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ activeOrganizationId: null })
  })

  it.each(['pending', 'invalidated'] as const)(
    'cancels the invitation of an unfinished %s claim and requires a fresh proof after retirement',
    async (state) => {
      const served = await instance()
      const organization = await team()
      const address = `retired-${unique()}@example.com`
      const recipient = await person(address)
      const { cookie } = await signIn(recipient)
      const identifiers = { userName: `retired-${unique()}`, externalId: `idp-${unique()}` }
      const first = await provision(served, organization, address, identifiers)
      const oldInvitationId = first.claim.invitation_id
      if (!oldInvitationId) throw new Error('Expected a SCIM-issued invitation')
      const url = `${served.url}/scim/v2/${organization.id}/Users/${first.id}`
      const headers = {
        authorization: `Bearer ${organization.secret}`,
        'content-type': 'application/scim+json',
      }
      const delivery = () =>
        db
          .selectFrom('invitation_deliveries')
          .selectAll()
          .where('invitation_id', '=', oldInvitationId)
          .executeTakeFirstOrThrow()
      if (state === 'invalidated') {
        // A work address change invalidates the claim and leaves the invitation live.
        expect(
          (
            await fetch(url, {
              method: 'PUT',
              headers,
              body: JSON.stringify({
                schemas: [SCIM_URN.user],
                ...identifiers,
                emails: [{ type: 'work', value: `new-${unique()}@example.com` }],
              }),
            })
          ).status,
        ).toBe(200)
        await db
          .updateTable('invitation_deliveries')
          .set({ state: 'smtp_accepted', attempts: 1, smtp_accepted_at: new Date() })
          .where('invitation_id', '=', oldInvitationId)
          .execute()
      }
      const before = await snapshot(organization.id)
      const previousClaim = before.claims.find((claim) => claim.id === first.claim.id)
      expect(previousClaim?.invalidated_at).toEqual(
        state === 'invalidated' ? expect.any(Date) : null,
      )
      expect(before.invitations).toEqual([
        expect.objectContaining({ id: oldInvitationId, status: 'pending' }),
      ])
      const previousDelivery = await delivery()

      const deletion = await fetch(url, { method: 'DELETE', headers })
      expect(deletion.status).toBe(204)
      expect(await deletion.text()).toBe('')
      const retired = await snapshot(organization.id)
      expect(retired.invitations).toEqual([{ ...before.invitations[0], status: 'canceled' }])
      expect(retired.members).toEqual(before.members)
      expect(retired.claims).toEqual([
        { ...previousClaim, invalidated_at: previousClaim?.invalidated_at ?? expect.any(Date) },
      ])
      expect(retired.events).toContainEqual({
        action: 'membership.invitation_cancelled',
        actor_type: 'scim_connection',
        actor_id: first.claim.connection_id,
        credential_type: 'none',
        credential_id: null,
        target_type: 'invitation',
        target_id: oldInvitationId,
        details: {},
      })
      if (state === 'pending') {
        expect(await delivery()).toEqual({
          ...previousDelivery,
          state: 'skipped',
          last_error_code: 'invitation_ineligible',
          updated_at: expect.any(Date),
        })
      } else {
        expect(await delivery()).toEqual(previousDelivery)
      }

      const fresh = await provision(served, organization, address, identifiers)
      const newInvitationId = fresh.claim.invitation_id
      expect(fresh.id).not.toBe(first.id)
      if (!newInvitationId) throw new Error('Expected a fresh invitation')
      expect(newInvitationId).not.toBe(oldInvitationId)
      const beforeProof = await snapshot(organization.id)
      expect(beforeProof.members).toEqual(before.members)
      expect(beforeProof.entries.find((entry) => entry.id === fresh.id)).toMatchObject({
        linked_user_id: null,
        linked_member_id: null,
      })
      const refused = await accept(served, cookie, oldInvitationId)
      expect(refused).toMatchObject({ status: 400, body: { code: 'INVITATION_NOT_FOUND' } })
      expect(refused).toEqual(await accept(served, cookie, randomUUID()))
      expect(await snapshot(organization.id)).toEqual(beforeProof)
      expect((await accept(served, cookie, newInvitationId)).status).toBe(200)
      const afterProof = await snapshot(organization.id)
      const member = afterProof.members.find((row) => row.userId === recipient)
      expect(member).toMatchObject({ role: 'member' })
      expect(afterProof.entries).toEqual([
        retired.entries[0],
        expect.objectContaining({
          id: fresh.id,
          linked_user_id: recipient,
          linked_member_id: member?.id,
        }),
      ])
      expect(claimed(afterProof.events).map((event) => event.target_id)).toEqual([fresh.id])
    },
  )
  it.each(['issued', 'issued without delivery', 'issued before auditing', 'renewed'] as const)(
    'preserves an invitation %s by a local owner when its SCIM User retires',
    async (authority) => {
      const served = await instance()
      const organization = await team()
      const owner = organization.people.owner
      const address = `local-${unique()}@example.com`
      const recipient = await person(address)
      let localId: string | undefined
      if (authority === 'issued before auditing') {
        const legacy = await db
          .insertInto('auth.invitation')
          .values({
            organizationId: organization.id,
            inviterId: owner,
            email: address,
            role: 'member',
            status: 'pending',
            expiresAt: sql<Date>`clock_timestamp() + interval '1 hour'`,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        localId = legacy.id
        await db
          .insertInto('invitation_deliveries')
          .values({
            invitation_id: localId,
            state: 'failed',
            last_error_code: 'legacy_delivery_unknown',
          })
          .execute()
      } else if (authority !== 'renewed') {
        localId = (await appInvitation(organization, owner, address)).id
        if (authority === 'issued without delivery')
          await db
            .deleteFrom('invitation_deliveries')
            .where('invitation_id', '=', localId)
            .execute()
      }
      const { id, claim } = await provision(served, organization, address)
      const invitationId = claim.invitation_id
      if (!invitationId) throw new Error('Expected the claim to bind the invitation')
      if (localId) {
        expect(invitationId).toBe(localId)
      } else {
        // Backdate the generation past the resend cooldown, then renew through the same
        // service as the dashboard. Its generation and expiry now belong to local authority.
        await sql`UPDATE invitation_deliveries SET generation_started_at = now() - interval '2 minutes',
          updated_at = now() - interval '2 minutes' WHERE invitation_id = ${invitationId}`.execute(
          db,
        )
        const renewed = await appInvitation(organization, owner, address, {
          resend: true,
          invitationId,
          expectedGeneration: 1,
          requestId: randomUUID(),
        })
        expect(renewed.id).toBe(invitationId)
        expect(renewed.expiresAt.getTime()).toBeGreaterThan(claim.expires_at.getTime())
      }
      const delivery = () =>
        db
          .selectFrom('invitation_deliveries')
          .selectAll()
          .where('invitation_id', '=', invitationId)
          .executeTakeFirstOrThrow()
      const before = await snapshot(organization.id)
      const delivered = await delivery()
      if (authority === 'issued without delivery') expect(delivered.scim_issued).toBe(true)
      const response = await fetch(`${served.url}/scim/v2/${organization.id}/Users/${id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${organization.secret}` },
      })
      expect(response.status).toBe(204)
      const retired = await snapshot(organization.id)
      expect(retired.invitations).toEqual(before.invitations)
      expect(retired.claims).toEqual([{ ...claim, invalidated_at: expect.any(Date) }])
      expect(retired.events).toEqual([
        ...before.events,
        expect.objectContaining({ action: 'scim_user.retired', target_id: id }),
      ])
      expect(await delivery()).toEqual(delivered)

      const answer = await accept(served, (await signIn(recipient)).cookie, invitationId)
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      const after = await snapshot(organization.id)
      expect(after.entries).toEqual(retired.entries)
      expect(after.claims).toEqual(retired.claims)
      expect(after.members).toContainEqual({
        id: expect.any(String),
        userId: recipient,
        role: 'member',
      })
      expect(claimed(after.events)).toEqual([])
    },
  )
  it('admits an account another entry links without a second link', async () =>
    verifyLinkedElsewhere(await instance()))
  it('completes once under repeated and concurrent acceptance', async () =>
    verifyReplay(await instance()))
  it('never completes an uninvited claim through invitation acceptance', async () =>
    verifyUntouched(await instance()))

  it.each(['bound', 'independent'] as const)(
    'accepts only the exact %s invitation when duplicate invitation rows hold the same mailbox',
    async (which) => {
      const served = await instance()
      const organization = await team()
      const mailbox = `duplicated-${unique()}@example.com`
      const recipient = await person(mailbox)
      const browser = await signIn(recipient)
      const bound = await provision(served, organization, mailbox)
      const boundId = bound.claim.invitation_id
      if (!boundId) throw new Error('Expected an invitation-bound claim')
      // Current issuance cannot produce duplicates. Seed the independently valid legacy row.
      const independent = await db
        .insertInto('auth.invitation')
        .values({
          organizationId: organization.id,
          email: mailbox,
          inviterId: organization.people.admin,
          role: 'member',
          status: 'pending',
          expiresAt: sql<Date>`clock_timestamp() + interval '1 hour'`,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      const invitations = (await snapshot(organization.id)).invitations
      const mail = await invitationMail(organization.id)
      expect(mail.reservations).toHaveLength(1)
      expect(mail.jobs).toEqual([{ invitationId: boundId, generation: 1 }])

      const other = await provision(served, organization, mailbox)
      expect(other.claim).toMatchObject({ purpose: 'sso_enrollment', invitation_id: null })
      const before = await snapshot(organization.id)
      expect(before.invitations).toEqual(invitations)
      const selected = which === 'bound' ? boundId : independent.id
      const response =
        which === 'bound'
          ? await served.auth.api.acceptInvitation({
              body: { invitationId: selected },
              headers: new Headers({ cookie: browser.cookie }),
              asResponse: true,
            })
          : await nativeTeamPost(served, 'accept-invitation', browser.cookie, {
              invitationId: selected,
            })
      expect(response.status).toBe(200)
      const after = await snapshot(organization.id)
      const recipientMemberships = after.members.filter(({ userId }) => userId === recipient)
      expect(recipientMemberships).toEqual([
        { id: expect.any(String), userId: recipient, role: 'member' },
      ])
      expect(after.invitations).toEqual(
        invitations.map((row) => (row.id === selected ? { ...row, status: 'accepted' } : row)),
      )
      expect(after.claims).toEqual(
        before.claims.map((row) =>
          which === 'bound' && row.id === bound.claim.id
            ? { ...row, completed_at: expect.any(Date) }
            : row,
        ),
      )
      expect(after.entries).toEqual(
        before.entries.map((row) =>
          which === 'bound' && row.id === bound.id
            ? { ...row, linked_user_id: recipient, linked_member_id: recipientMemberships[0]?.id }
            : row,
        ),
      )
      expect(after.events.slice(before.events.length)).toMatchObject([
        {
          action: 'membership.accepted',
          target_id: selected,
          actor_id: recipient,
          credential_id: browser.sessionId,
          details: {},
        },
        ...(which === 'bound'
          ? [
              {
                action: 'scim_user.claimed',
                target_id: bound.id,
                actor_id: recipient,
                credential_id: browser.sessionId,
                details: {},
              },
            ]
          : []),
      ])
      expect(await invitationMail(organization.id)).toEqual(mail)
      expect(await representation(served, organization, bound.id)).toBe(bound.text)
      expect(await representation(served, organization, other.id)).toBe(other.text)
    },
  )

  it.each(['an outdated role', 'a departed inviter'] as const)(
    'leaves the SCIM claim pending after replacing an invitation with %s',
    async (condition) => {
      const served = await instance()
      const organization = await team()
      const { owner, admin } = organization.people
      const mailbox = `replace-${unique()}@example.com`
      const recipient = await person(mailbox)
      const { cookie: recipientCookie } = await signIn(recipient)
      const { cookie: ownerCookie, sessionId: ownerSession } = await signIn(owner, organization.id)
      const old = await appInvitation(organization, admin, mailbox)
      const ownerPost = (path: string, body: Json) =>
        nativeTeamPost(served, path, ownerCookie, body, organization.id)
      if (condition === 'an outdated role') {
        await db
          .updateTable('auth.invitation')
          .set({ role: 'admin' })
          .where('id', '=', old.id)
          .execute()
      } else {
        const removed = await removeInviter(served, organization, ownerCookie, admin)
        expect(removed.status).toBe(200)
      }
      const mail = await invitationMail(organization.id)
      const occupied = await provision(served, organization, mailbox)
      expect(occupied.claim).toMatchObject({ purpose: 'sso_enrollment', invitation_id: null })
      expect(await invitationMail(organization.id)).toEqual(mail)

      let before = await snapshot(organization.id)
      const refused = await accept(served, recipientCookie, old.id)
      if (condition === 'an outdated role') {
        expect(refused).toEqual({ status: 403, body: denied })
      } else {
        expect(refused).toMatchObject({ status: 400, body: { code: inviterLeft } })
        const read = await fetch(
          `${served.url}/api/auth/organization/get-invitation?id=${old.id}`,
          {
            headers: { cookie: recipientCookie },
          },
        )
        expect(read.status).toBe(400)
        expect(await read.json()).toEqual(refused.body)
        const recover = () =>
          ownerPost('invite-member', {
            organizationId: organization.id,
            email: mailbox,
            invitationId: old.id,
            resend: true,
            expectedGeneration: 1,
            requestId: randomUUID(),
          })
        const resend = await recover()
        expect(resend.status).toBe(409)
        expect(await resend.json()).toMatchObject({ code: inviterLeft })
        expect(await snapshot(organization.id)).toEqual(before)
        await db
          .updateTable('auth.invitation')
          .set({ expiresAt: sql<Date>`clock_timestamp() - interval '1 second'` })
          .where('id', '=', old.id)
          .execute()
        before = await snapshot(organization.id)
        const replace = await recover()
        expect(replace.status).toBe(409)
        expect(await replace.json()).toMatchObject({ code: inviterLeft })
      }
      expect(await snapshot(organization.id)).toEqual(before)
      expect(await invitationMail(organization.id)).toEqual(mail)
      expect((await ownerPost('cancel-invitation', { invitationId: old.id })).status).toBe(200)
      const fresh = await ownerPost('invite-member', {
        organizationId: organization.id,
        email: mailbox,
        role: 'member',
      })
      expect(fresh.status).toBe(200)
      const replacement = (await fresh.json()) as { id: string }
      const issuedMail = await invitationMail(organization.id)
      expect(issuedMail.jobs).toEqual([
        ...mail.jobs,
        expect.objectContaining({ invitationId: replacement.id, generation: 1 }),
      ])
      expect(issuedMail.reservations).toEqual([
        ...mail.reservations,
        expect.objectContaining({ user_id: owner }),
      ])
      expect((await accept(served, recipientCookie, replacement.id)).status).toBe(200)
      const after = await snapshot(organization.id)
      expect(after.invitations).toEqual(
        expect.arrayContaining([
          { ...before.invitations[0], status: 'canceled' },
          expect.objectContaining({
            id: replacement.id,
            status: 'accepted',
            role: 'member',
            inviterId: owner,
          }),
        ]),
      )
      expect(after.invitations).toHaveLength(2)
      expect(after.members.filter(({ userId }) => userId === recipient)).toEqual([
        { id: expect.any(String), userId: recipient, role: 'member' },
      ])
      expect(after.claims).toEqual(before.claims)
      expect(after.entries).toEqual(before.entries)
      expect(after.events.slice(before.events.length)).toMatchObject([
        {
          action: 'membership.invitation_cancelled',
          target_id: old.id,
          actor_id: owner,
          credential_id: ownerSession,
        },
        {
          action: 'membership.invited',
          target_id: replacement.id,
          actor_id: owner,
          credential_id: ownerSession,
        },
        { action: 'membership.accepted', target_id: replacement.id, actor_id: recipient },
      ])
      expect(await invitationMail(organization.id)).toEqual(issuedMail)
      expect(await representation(served, organization, occupied.id)).toBe(occupied.text)
    },
  )

  it.each(['acceptance', 'departure'] as const)(
    'preserves the invitation-free claim when %s commits first',
    async (first) => {
      const served = await instance()
      const organization = await team()
      const { owner, admin } = organization.people
      const mailbox = `inviter-race-${unique()}@example.com`
      const invitation = await appInvitation(organization, admin, mailbox)
      const occupied = await provision(served, organization, mailbox)
      expect(occupied.claim).toMatchObject({ purpose: 'sso_enrollment', invitation_id: null })
      const recipient = await person(mailbox)
      const { cookie: recipientCookie, sessionId: recipientSession } = await signIn(recipient)
      const { cookie: ownerCookie, sessionId: ownerSession } = await signIn(owner, organization.id)
      const before = await snapshot(organization.id)
      const mail = await invitationMail(organization.id)
      const actions = {
        acceptance: () =>
          nativeTeamPost(served, 'accept-invitation', recipientCookie, {
            invitationId: invitation.id,
          }),
        departure: () => removeInviter(served, organization, ownerCookie, admin),
      }
      const second = first === 'acceptance' ? 'departure' : 'acceptance'
      const requests: Partial<Record<keyof typeof actions, Promise<Response>>> = {}
      const barrier = await owned.pool.connect()
      try {
        await barrier.query('BEGIN')
        await barrier.query('SELECT id FROM auth.organization WHERE id = $1 FOR UPDATE', [
          organization.id,
        ])
        const { rows } = await barrier.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        const barrierPid = rows[0]?.pid
        if (!barrierPid) throw new Error('Expected the barrier backend PID')
        requests[first] = actions[first]()
        const [firstWaiter] = await blockedBy(barrierPid)
        if (!firstWaiter) throw new Error('Expected the first request to hold its queue position')
        requests[second] = actions[second]()
        // PostgreSQL reports the earlier queued writer as the later writer's blocker.
        await blockedBy(firstWaiter)
        expect(await snapshot(organization.id)).toEqual(before)
        await barrier.query('COMMIT')
      } finally {
        await barrier.query('ROLLBACK')
        barrier.release()
        await Promise.allSettled(Object.values(requests))
      }
      const accepted = await requests.acceptance
      const departed = await requests.departure
      expect(departed?.status).toBe(200)
      expect(accepted?.status).toBe(first === 'acceptance' ? 200 : 400)
      if (first === 'departure') expect(await accepted?.json()).toMatchObject({ code: inviterLeft })
      const after = await snapshot(organization.id)
      expect(after.claims).toEqual(before.claims)
      expect(after.entries).toEqual(before.entries)
      expect(after.members.filter(({ userId }) => userId === admin)).toEqual([])
      expect(after.members.filter(({ userId }) => userId === recipient)).toEqual(
        first === 'acceptance'
          ? [{ id: expect.any(String), userId: recipient, role: 'member' }]
          : [],
      )
      expect(after.invitations).toEqual(
        first === 'acceptance'
          ? [{ ...before.invitations[0], status: 'accepted' }]
          : before.invitations,
      )
      expect(after.events.slice(before.events.length)).toMatchObject([
        ...(first === 'acceptance'
          ? [
              {
                action: 'membership.accepted',
                target_id: invitation.id,
                actor_id: recipient,
                credential_id: recipientSession,
                details: {},
              },
            ]
          : []),
        {
          action: 'membership.removed',
          target_id: admin,
          actor_id: owner,
          credential_id: ownerSession,
          details: {},
        },
      ])
      expect(
        await db
          .selectFrom('organization_operations')
          .select(['operation', 'actor_user_id', 'target_user_id'])
          .where('organization_id', '=', organization.id)
          .execute(),
      ).toEqual([{ operation: 'member_removed', actor_user_id: owner, target_user_id: admin }])
      expect(await invitationMail(organization.id)).toEqual(mail)
      expect(await representation(served, organization, occupied.id)).toBe(occupied.text)
    },
  )

  it('commits the link, completion, membership and events together', async () =>
    verifyAtomicity(await instance()))
  it.each(['app', 'scim'] as const)(
    'rechecks the addressee of an %s invitation after waiting for the account lock',
    async (source) => verifyAddressee(await instance(), source),
    30_000,
  )
  it(
    'takes the claim and entry locks after the organization lock',
    async () => verifyLockOrder(await instance()),
    30_000,
  )

  it('detects each weakened protection in a source copy', async () => {
    // Unmutated copies pass every verifier.
    const control = await instance(await completionCopy(), await authCopy())
    for (const verify of Object.values(verifiers)) await verify(control)
    const apart = '__scimClaimAuditApart'
    ;(globalThis as Record<string, unknown>)[apart] = db
    const completionMutants: [keyof typeof verifiers, [string, string][]][] = [
      // An expired claim completed.
      ['expiredClaim', [['      !claim.current ||\n', '']]],
      // A live blocker ignored.
      [
        'tombstones',
        [['    if (blocked) return { refused: true }', '    if (false) return { refused: true }']],
      ],
      // The blocker consulted only for a claim that would be completed.
      [
        'tombstones',
        [
          ['    if (blocked) return { refused: true }\n', ''],
          [
            '    if (linked) return admitted\n',
            '    if (linked) return admitted\n    if (blocked) return { refused: true }\n',
          ],
        ],
      ],
      // An account another live entry links linked a second time.
      ['linkedElsewhere', [['    if (linked) return admitted\n', '']]],
      // A claim without an invitation completed by its mailbox.
      [
        'untouched',
        [
          [
            "      .where('invitation_id', '=', proof.invitationId)",
            "      .where((eb) => eb.or([eb('invitation_id', '=', proof.invitationId), eb.and([eb('invitation_id', 'is', null), eb('work_email', '=', proof.mailbox)])]))",
          ],
        ],
      ],
      // The claim event written in a transaction of its own.
      [
        'atomicity',
        [
          [
            '    await writeAuditEvent(trx, {',
            `    await (globalThis as any).${apart}.transaction().execute((apart: any) => writeAuditEvent(apart, {`,
          ],
          ['      targetId: entryId,\n    })\n', '      targetId: entryId,\n    }))\n'],
        ],
      ],
      // The account's profile, or its verified address, overwritten from the entry.
      [
        'completion',
        [
          [
            '    await writeAuditEvent(trx, {',
            "    await trx.updateTable('auth.user').set({ name: 'Provisioned Person' }).where('id', '=', proof.userId).execute()\n    await writeAuditEvent(trx, {",
          ],
        ],
      ],
      [
        'completion',
        [
          [
            '    await writeAuditEvent(trx, {',
            "    await trx.updateTable('auth.user').set((eb) => ({ email: eb.selectFrom('scim_users').select('work_email').where('id', '=', entryId), emailVerified: true })).where('id', '=', proof.userId).execute()\n    await writeAuditEvent(trx, {",
          ],
        ],
      ],
    ]
    const policyMutants: [keyof typeof verifiers, [string, string][]][] = [
      // The addressee no longer rechecked after the locks.
      [
        'addressee',
        [['    stored.email.trim().toLowerCase() !== email.trim().toLowerCase() ||\n', '']],
      ],
      // The claim and entry locked before the organization.
      [
        'lockOrder',
        [
          [
            '    if (!target) throw teamRoleDenied()\n    const organization = await trx',
            '    if (!target) throw teamRoleDenied()\n    await scimClaims?.invitation(trx, { organizationId: target.organizationId, invitationId, userId: actor.user.id, mailbox: user.email.trim().toLowerCase(), audit: auditActor(actor) })\n    const organization = await trx',
          ],
        ],
      ],
    ]
    // Replay passes several guards in turn: Better Auth's early status check and the HTTP
    // recipient fence, then the policy's status and membership rechecks under the locks and
    // its conditional status update, then the completion's own pending checks. Each alone is
    // shadowed by the next, so the replay mutant removes every guard after the early check.
    const replayMutant = {
      completion: [
        ['      claim.completed_at !== null ||\n', ''],
        ['    if (entry.linked_user_id !== null) return admitted\n', ''],
        ["      .where('linked_user_id', 'is', null)\n", ''],
        ["      .where('completed_at', 'is', null)\n", ''],
      ] as [string, string][],
      policy: [
        ["||\n    stored.status !== 'pending'\n", '\n'],
        ['  if (member) throw recipientAlreadyMember()\n', ''],
        [
          "    .where('id', '=', stored.id)\n    .where('status', '=', 'pending')\n",
          "    .where('id', '=', stored.id)\n",
        ],
      ] as [string, string][],
    }
    const survivors: string[] = []
    const outcome = (run: Promise<void>) =>
      run.then(
        () => 'survived',
        (error: Error) =>
          error.name === 'AssertionError' ? 'killed' : `errored: ${error.message}`,
      )
    for (const [name, mutations] of completionMutants) {
      const result = await outcome(
        verifiers[name](await instance(await completionCopy(...mutations), await authCopy())),
      )
      if (result !== 'killed') survivors.push(`${name}: ${mutations[0]?.[1]} (${result})`)
    }
    for (const [name, mutations] of policyMutants) {
      const result = await outcome(
        verifiers[name](await instance(await completionCopy(), await authCopy(...mutations))),
      )
      if (result !== 'killed') survivors.push(`${name}: ${mutations[0]?.[1]} (${result})`)
    }
    const replay = await outcome(
      verifiers.replay(
        await instance(
          await completionCopy(...replayMutant.completion),
          await authCopy(...replayMutant.policy),
        ),
      ),
    )
    if (replay !== 'killed') survivors.push(`replay: every recheck removed (${replay})`)
    delete (globalThis as Record<string, unknown>)[apart]
    expect(survivors).toEqual([])
    // The atomicity mutant writes its event on a separate application connection inside the
    // acceptance transaction; that wait is what it breaks, and this test asserts it differently.
    takePoolOrderViolations()
  }, 600_000)

  // The production assembly, as startServer builds it: productionAuthOptions for Better Auth
  // and productionAppOptions for the app.
  const unreachable = async (): Promise<never> => {
    throw new Error('Invitation acceptance must not reach this collaborator')
  }
  async function productionAcceptance(
    server: Pick<typeof import('./server.ts'), 'productionAppOptions' | 'productionAuthOptions'>,
    enabled: boolean,
    blocked?: 'mailbox' | 'inactive',
  ) {
    const config = loadConfig({
      DATABASE_URL: owned.url,
      BETTER_AUTH_SECRET: secret,
      PUBLIC_URL: origin,
      SCIM_PROVISIONING_ENABLED: String(enabled),
      SIGNUP: 'open',
    })
    const options = server.productionAuthOptions({
      config,
      pool: authPool,
      db,
      mailer: { send: unreachable },
      invitationDelivery: {
        db,
        queue: {
          enqueue: unreachable,
          retireExpiredInvitationEmailJobs: unreachable,
          hasLiveInvitationEmailJob: unreachable,
        },
      },
      invitationMailLimits: { secret },
      jobs: { enqueue: unreachable },
    })
    const auth = createAuth(options)
    const enqueueScimInvitation = vi.fn(async () => {})
    const url = await listen(
      createApp(
        server.productionAppOptions({
          config,
          db,
          auth,
          resolveCaller: createCallerResolver({ auth, db }),
          resolveMcpOAuth: unreachable,
          checkDb: async () => {},
          waitlist: { verify: unreachable, remove: unreachable },
          invitationMailLimits: { secret },
          webhookSettings: { enabled: false },
          webhookQueue: { enqueue: unreachable },
          notify: unreachable,
          notifyAttendeeNoShow: unreachable,
          googleCalendar: undefined,
          microsoftCalendar: undefined,
          zoomConference: undefined,
          enqueueCalendarSync: unreachable,
          enqueueCalendarWritebackRecovery: unreachable,
          mailboxProofQueue: { enqueue: unreachable },
          scimMappingNotices: { enqueue: unreachable },
          enqueueScimInvitation,
        }),
      ).fetch,
    )
    // When off, stage a claim that was issued before rollback.
    const issuer = enabled ? { url } : await instance(undefined)
    const organization = await team()
    const mailbox = `production-${unique()}@example.com`
    const { id, claim } = await provision(issuer, organization, mailbox)
    if (blocked === 'mailbox') {
      await db
        .insertInto('scim_membership_blocks')
        .values({
          organization_id: organization.id,
          identity_email: mailbox,
          source: 'scim',
          kind: 'suspension',
          connection_id: claim.connection_id,
          scim_user_id: id,
        })
        .execute()
    }
    if (blocked === 'inactive') {
      const patched = await fetch(`${issuer.url}/scim/v2/${organization.id}/Users/${id}`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${organization.secret}`,
          'content-type': 'application/scim+json',
        },
        body: JSON.stringify({
          schemas: [SCIM_URN.user],
          userName: `inactive-${unique()}`,
          active: false,
          emails: [{ value: mailbox, type: 'work', primary: true }],
        }),
      })
      expect(patched.status).toBe(200)
      await patched.body?.cancel()
    }
    const pat = await person(mailbox)
    const { cookie } = await signIn(pat)
    const before = await snapshot(organization.id)
    const answer = await accept({ url }, cookie, claim.invitation_id as string)
    const after = await snapshot(organization.id)
    return {
      scimClaims: options.scimClaims,
      enqueueScimInvitation,
      invitationId: claim.invitation_id,
      answer,
      readmissionStatus: (await confirmReadmission({ url }, cookie, organization.id, id)).status,
      before,
      after,
      claim: after.claims.find((row) => row.id === claim.id),
      entry: after.entries.find((row) => row.id === id),
      claimed: claimed(after.events).length,
      admitted: after.members.some((row) => row.userId === pat),
    }
  }

  async function verifyProductionAcceptance(
    server: Parameters<typeof productionAcceptance>[0],
    enabled: boolean,
  ) {
    const production = await productionAcceptance(server, enabled)
    expect(production.answer.status).toBe(enabled ? 200 : 403)
    expect(production.admitted).toBe(enabled)
    expect(production.claimed).toBe(enabled ? 1 : 0)
    if (enabled) {
      expect(production.claim?.completed_at).toBeInstanceOf(Date)
      expect(production.entry).toMatchObject({
        linked_user_id: expect.any(String),
        linked_member_id: expect.any(String),
      })
      expect(production.enqueueScimInvitation).toHaveBeenCalledWith({
        invitationId: production.invitationId,
        generation: 1,
      })
      expect(production.readmissionStatus).toBe(403)
    } else {
      expect(production.answer.body).toEqual(denied)
      expect(production.after).toEqual(production.before)
      expect(production.claim).toMatchObject({ completed_at: null, invalidated_at: null })
      expect(production.entry).toMatchObject({ linked_user_id: null, linked_member_id: null })
      expect(production.enqueueScimInvitation).not.toHaveBeenCalled()
      expect(production.readmissionStatus).toBe(404)
    }
    expect(production.scimClaims).not.toHaveProperty('link')
  }

  it.each([true, false])(
    'gates production invitation claim completion with SCIM set to %s',
    async (enabled) => {
      await verifyProductionAcceptance({ productionAppOptions, productionAuthOptions }, enabled)
    },
  )

  it.each(['mailbox', 'inactive'] as const)(
    'keeps stored %s admission restrictions effective after production rollback',
    async (blocked) => {
      const production = await productionAcceptance(
        { productionAppOptions, productionAuthOptions },
        false,
        blocked,
      )
      expect(production.answer).toEqual({ status: 403, body: denied })
      expect(production.after).toEqual(production.before)
    },
  )

  it('detects missing production claim completion in a source copy', async () => {
    await verifyProductionAcceptance(await serverCopy(), true)
    const mutant = await serverCopy([
      '    scimClaims: config.SCIM_PROVISIONING_ENABLED ? productionScimClaims : scimClaimAdmissionOnly,\n    baseURL:',
      '    scimClaims: undefined,\n    baseURL:',
    ])
    await expect(verifyProductionAcceptance(mutant, true)).rejects.toMatchObject({
      name: 'AssertionError',
    })
  })

  async function refuseReadmissionInOtherScope(
    served: Served,
    f: Awaited<ReturnType<typeof rehireFixture>>,
    organizationId: string,
    connectionId: string,
  ) {
    const entry = await db
      .insertInto('scim_users')
      .values({
        organization_id: organizationId,
        connection_id: connectionId,
        user_name: f.identifiers.userName,
        external_id: f.identifiers.externalId,
        work_email: f.mailbox,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('scim_user_claims')
      .values({
        organization_id: organizationId,
        connection_id: connectionId,
        scim_user_id: entry.id,
        work_email: f.mailbox,
        expires_at: f.fresh.claim.expires_at,
        purpose: 'retained_member_readmission',
      })
      .execute()

    const before = await snapshot(organizationId)
    const original = await snapshot(f.organization.id)
    const blocks = await f.blockers()
    expect(blocks).toEqual([
      expect.objectContaining({
        user_id: f.account,
        connection_id: f.first.claim.connection_id,
        scim_user_id: f.first.id,
        cleared_at: null,
      }),
    ])

    const refused = await confirmReadmission(
      served,
      f.survivingSession.cookie,
      organizationId,
      entry.id,
    )
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual(denied)
    expect(await snapshot(organizationId)).toEqual(before)
    expect(await snapshot(f.organization.id)).toEqual(original)
    expect(await f.blockers()).toEqual(blocks)
  }

  it('refuses readmission using a retired suspension from a different organization', async () => {
    const served = await instance()
    const f = await rehireFixture(served)
    const target = await team()
    await db
      .insertInto('auth.member')
      .values({
        organizationId: target.id,
        userId: f.account,
        role: 'member',
        createdAt: new Date(),
      })
      .execute()
    const connection = await db
      .selectFrom('scim_connections')
      .select('id')
      .where('organization_id', '=', target.id)
      .executeTakeFirstOrThrow()
    await refuseReadmissionInOtherScope(served, f, target.id, connection.id)
  })

  it('refuses readmission using a retired suspension from a different connection', async () => {
    const served = await instance()
    const f = await rehireFixture(served)
    // Allow a second connection in the fixture so the connection scope can be tested
    // independently of the organization scope.
    await sql`ALTER TABLE scim_connections DROP CONSTRAINT scim_connections_one_per_organization`.execute(
      db,
    )
    try {
      const connection = await db
        .insertInto('scim_connections')
        .values({ organization_id: f.organization.id })
        .returning('id')
        .executeTakeFirstOrThrow()
      await refuseReadmissionInOtherScope(served, f, f.organization.id, connection.id)
    } finally {
      // SCIM entries may be deleted only with their organization. Cascade this fixture
      // and restore the schema together before another case can use the database.
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('auth.organization').where('id', '=', f.organization.id).execute()
        await sql`ALTER TABLE scim_connections ADD CONSTRAINT scim_connections_one_per_organization UNIQUE (organization_id)`.execute(
          trx,
        )
      })
    }
  })
})
