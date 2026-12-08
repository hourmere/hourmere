import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  createAuth,
  createAuthPool,
  createBrowserSession,
  createCallerResolver,
  type SignupPolicy,
} from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { sql } from 'kysely'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  at,
  claimedDomainValues,
  oidcProviderValues,
  type SsoFixture,
  ssoFixture,
} from '../../../packages/db/src/sso-storage-fixtures.ts'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { insertHistoricalScimClaim } from './scim-claims-fixture.ts'
import { SCIM_URN } from './scim-discovery.ts'
import { productionAppOptions, productionSsoCapabilities, productRoutes } from './server.ts'
import {
  bindingCookieName,
  databaseClock,
  deliverMailboxProof,
  MAILBOX_PROOF_CONSUME_PATH,
  MAILBOX_PROOF_SEND_PATH,
  type MailboxProofEmailPayload,
} from './sso-mailbox-proof.ts'

const databaseUrl = process.env.DATABASE_URL
const publicUrl = 'https://scim-claim-renewal.example.test'
const secret = randomBytes(32).toString('base64url')
const signup = { mode: 'open', allowedDomains: [] } as const
const denied = 'team_management_access_denied'
const unavailable = 'scim_claim_renewal_unavailable'
const unexpected = async (): Promise<never> => {
  throw new Error('Unexpected external collaborator in SCIM renewal test')
}

type App = ReturnType<typeof createApp>
type Browser = { userId: string; cookie: string }
type Proof = Browser & { attemptId: string }
type Renewal = {
  predecessorClaimId: string
  expectedAdmissionRevision: number
  expectedBindingRevision: number
  proofAttemptId?: string
}

async function error(response: Response, status: number, code: string, label?: string) {
  expect(response.status, label).toBe(status)
  expect(await response.json()).toEqual({ error: code })
}

describe.skipIf(!databaseUrl)('SCIM invitation-free claim renewal', () => {
  let owned: TestDatabase
  let db: Db
  let authPool: ReturnType<typeof createAuthPool>
  let auth: ReturnType<typeof createAuth>
  let app: App
  let team: SsoFixture
  let owner: Browser
  let enrollment: Awaited<ReturnType<typeof enroll>>
  let jobs: MailboxProofEmailPayload[]
  let scimMail: ReturnType<typeof vi.fn<() => Promise<void>>>

  beforeAll(async () => {
    owned = await createTestDatabase(databaseUrl as string, undefined, { tag: 'scim_renewal' })
    db = createDb(owned.pool)
    authPool = createAuthPool(owned.url, signup)
    auth = createAuth({
      db,
      pool: authPool,
      baseURL: publicUrl,
      secret,
      signup,
      scimResourcesEnabled: true,
      mailer: { send: unexpected },
    })
  }, 60_000)

  afterAll(async () => {
    try {
      await authPool?.end()
    } finally {
      await owned?.drop()
    }
  })

  beforeEach(async () => {
    const fixtureClient = await owned.pool.connect()
    try {
      team = await ssoFixture(fixtureClient)
    } finally {
      fixtureClient.release()
    }
    jobs = []
    scimMail = vi.fn(async () => {})
    app = instance()
    owner = await browser(team.owner)
    enrollment = await enroll()
  })

  function instance({
    fixture = true,
    scim = true,
    oidc = true,
    saml = true,
    policy = signup,
  }: {
    fixture?: boolean
    scim?: boolean
    oidc?: boolean
    saml?: boolean
    policy?: SignupPolicy
  } = {}) {
    const config = loadConfig({
      DATABASE_URL: owned.url,
      BETTER_AUTH_SECRET: secret,
      PUBLIC_URL: publicUrl,
      SIGNUP: policy.mode,
      SCIM_PROVISIONING_ENABLED: String(scim),
      SSO_OIDC_ENABLED: String(oidc),
      // Keeping the other protocol on checks that it cannot re-enable OIDC renewal.
      SSO_SAML_ENABLED: String(saml),
    })
    const capabilities = productionSsoCapabilities(config)
    const invitationMailLimits = { secret }
    const production = productionAppOptions({
      config,
      db,
      auth,
      resolveCaller: createCallerResolver({ auth, db, ssoCapabilities: capabilities }),
      resolveMcpOAuth: unexpected,
      checkDb: async () => {},
      waitlist: { verify: unexpected, remove: unexpected },
      invitationMailLimits,
      webhookSettings: { enabled: false },
      webhookQueue: { enqueue: unexpected },
      notify: unexpected,
      notifyAttendeeNoShow: unexpected,
      googleCalendar: undefined,
      microsoftCalendar: undefined,
      zoomConference: undefined,
      enqueueCalendarSync: unexpected,
      enqueueCalendarWritebackRecovery: unexpected,
      mailboxProofQueue: {
        async enqueue(_name, payload) {
          jobs.push(payload)
          return 'synthetic-mailbox-proof'
        },
      },
      scimMappingNotices: { enqueue: unexpected },
      enqueueScimInvitation: scimMail,
    })
    if (!fixture) return createApp(production)
    return createApp({
      ...production,
      routes: productRoutes({
        ...capabilities,
        publicUrl,
        db,
        invitationMailLimits,
        socialProviders: config.socialProviders,
        scimProvisioningEnabled: scim,
        scimResourcesEnabled: scim,
        scimSignup: policy,
        ssoExplicitScimClaims: true,
      }),
    })
  }

  async function browser(userId: string, organizationId = team.team): Promise<Browser> {
    const issued = await db
      .transaction()
      .execute(async (trx) =>
        createBrowserSession(
          trx,
          { publicUrl, secret },
          { userId, organizationId, now: await databaseClock(trx), headers: new Headers() },
        ),
      )
    return { userId, cookie: issued.cookie.split(';')[0] as string }
  }

  async function enroll() {
    const domain = await db
      .insertInto('sso_domains')
      .values(claimedDomainValues(team.team, `team-${randomUUID()}.example.com`))
      .returning(['id', 'name'])
      .executeTakeFirstOrThrow()
    const provider = await db
      .insertInto('sso_providers')
      .values({ ...oidcProviderValues(team.team), enabled: true })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('sso_provider_domains')
      .values({ organization_id: team.team, provider_id: provider.id, domain_id: domain.id })
      .execute()
    const connection = await db
      .insertInto('scim_connections')
      .values({ organization_id: team.team, sso_provider_id: provider.id })
      .returning(['id', 'sso_binding_revision'])
      .executeTakeFirstOrThrow()
    const scope = { organization_id: team.team, connection_id: connection.id }
    const mailbox = `person@${domain.name}`
    const entry = await db
      .insertInto('scim_users')
      .values({ ...scope, user_name: randomUUID(), work_email: mailbox })
      .returning(['id', 'admission_revision', 'user_name'])
      .executeTakeFirstOrThrow()
    const claim = await db
      .insertInto('scim_user_claims')
      .values({
        ...scope,
        scim_user_id: entry.id,
        work_email: mailbox,
        purpose: 'sso_enrollment',
        created_at: sql`clock_timestamp() - interval '49 hours'`,
        expires_at: sql`clock_timestamp() - interval '1 hour'`,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    const token = `scim_${randomBytes(32).toString('base64url')}`
    await db
      .insertInto('scim_provisioning_tokens')
      .values({
        name: 'Synthetic directory',
        organization_id: team.team,
        token_hash: createHash('sha256').update(token).digest('base64url'),
      })
      .execute()
    return {
      domain,
      provider,
      scope,
      mailbox,
      entry,
      claim,
      token,
      input: {
        predecessorClaimId: claim.id,
        expectedAdmissionRevision: entry.admission_revision,
        expectedBindingRevision: connection.sso_binding_revision,
      },
    }
  }

  function sessionWrite(
    path: string,
    body: object,
    options: {
      method?: 'POST' | 'PUT'
      who?: Browser
      target?: App
      headers?: Record<string, string | null>
    } = {},
  ) {
    const { method = 'POST', who = owner, target = app, headers = {} } = options
    const requestHeaders = new Headers({
      cookie: who.cookie,
      origin: publicUrl,
      'content-type': 'application/json',
      'x-expected-organization-id': team.team,
    })
    for (const [name, value] of Object.entries(headers)) {
      if (value === null) requestHeaders.delete(name)
      else requestHeaders.set(name, value)
    }
    return target.request(new URL(path, publicUrl), {
      method,
      headers: requestHeaders,
      body: JSON.stringify(body),
    })
  }

  function renew(
    input: Renewal = enrollment.input,
    options: Parameters<typeof sessionWrite>[2] & {
      organizationId?: string
      entryId?: string
    } = {},
  ) {
    const { organizationId = team.team, entryId = enrollment.entry.id } = options
    return sessionWrite(
      `/api/v1/organizations/${organizationId}/provisioning/users/${entryId}/renew-claim`,
      input,
      options,
    )
  }

  function directory(method: string, body?: object, path = `Users/${enrollment.entry.id}`) {
    return app.request(new URL(`/scim/v2/${team.team}/${path}`, publicUrl), {
      method,
      headers: {
        authorization: `Bearer ${enrollment.token}`,
        'content-type': 'application/scim+json',
      },
      ...(body && { body: JSON.stringify(body) }),
    })
  }

  function patch(path: string, value: unknown) {
    return directory('PATCH', {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [{ op: 'replace', path, value }],
    })
  }

  async function challenge(response: Response) {
    expect(response.status).toBe(403)
    const { attemptId, ...result } = (await response.json()) as { attemptId: string }
    expect(attemptId).toMatch(/^[\da-f-]{36}$/)
    expect(result).toEqual({
      error: 'sso_reauthentication_required',
      proofMethods: ['mailbox'],
      expiresAt: expect.any(String),
    })
    return attemptId
  }

  function prove(input: Renewal = enrollment.input, who = owner): Promise<Proof> {
    return proveChallenge(renew(input, { who }), who)
  }

  async function proveChallenge(
    challenged: Promise<Response> | Response,
    who: Browser,
  ): Promise<Proof> {
    const response = await challenged
    const attemptId = await challenge(response)
    const binding = response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${bindingCookieName(publicUrl)}=`))
    expect(binding).toBeDefined()
    const proof = {
      ...who,
      attemptId,
      cookie: `${who.cookie}; ${binding?.split(';')[0]}`,
    }
    expect(
      (await sessionWrite(MAILBOX_PROOF_SEND_PATH, { attemptId }, { who: proof })).status,
    ).toBe(202)
    const job = jobs.at(-1)
    expect(job?.attemptId).toBe(attemptId)
    if (!job) throw new Error('Missing fake mailbox-proof job')
    let token: string | undefined
    await deliverMailboxProof(
      {
        capabilities: { ssoOidcEnabled: true, ssoSamlEnabled: true },
        db,
        publicUrl,
        secret,
        signInMailMaxPerHour: 20,
        signInMailMaxPerDay: 20,
        mailMaxPerHour: 0,
        mailer: {
          async send(message) {
            token = /#attempt=[\da-f-]+&token=([A-Za-z0-9_-]+)/.exec(message.text)?.[1]
          },
        },
      },
      job,
    )
    expect(token !== undefined).toBe(true)
    const verified = await sessionWrite(
      MAILBOX_PROOF_CONSUME_PATH,
      { attemptId, token },
      { who: proof },
    )
    expect(verified.status).toBe(200)
    expect(await verified.json()).toEqual({ status: 'proven' })
    return proof
  }

  function retry(proof: Proof, input: Renewal = enrollment.input, target = app) {
    return renew({ ...input, proofAttemptId: proof.attemptId }, { who: proof, target })
  }

  const claimRows = () =>
    db
      .selectFrom('scim_user_claims')
      .selectAll()
      .where('scim_user_id', '=', enrollment.entry.id)
      .orderBy('created_at')
      .execute()

  const entry = () =>
    db
      .selectFrom('scim_users')
      .selectAll()
      .where('id', '=', enrollment.entry.id)
      .executeTakeFirstOrThrow()

  const audit = () =>
    db
      .selectFrom('audit_events')
      .select(['actor_id', 'actor_type', 'credential_type', 'details', 'target_type', 'target_id'])
      .where('organization_id', '=', team.team)
      .where('action', '=', 'scim_user.claim_renewed')
      .execute()

  const attempt = (id: string) =>
    db
      .selectFrom('sso_attempts')
      .select('consumed_at')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()

  const expiry = (id: string, secondsFromNow: number) =>
    db
      .updateTable('scim_user_claims')
      .set({
        created_at: sql`clock_timestamp() + (${secondsFromNow} * interval '1 second') - interval '48 hours'`,
        expires_at: sql`clock_timestamp() + (${secondsFromNow} * interval '1 second')`,
      })
      .where('id', '=', id)
      .execute()

  async function deliveryEffects() {
    return {
      ...(await db
        .selectNoFrom([
          sql<string>`(select count(*) from invitation_email_requests)`.as('invitationBudget'),
          sql<string>`(select count(*) from invitation_deliveries)`.as('deliveries'),
          sql<string>`(select count(*) from notification_email_sends)`.as('sends'),
        ])
        .executeTakeFirstOrThrow()),
      queuedProofMail: jobs.length,
      queuedScimMail: scimMail.mock.calls.length,
      invitations: await db
        .selectFrom('auth.invitation')
        .selectAll()
        .where('organizationId', '=', team.team)
        .orderBy('id')
        .execute(),
      blockers: await db
        .selectFrom('scim_membership_blocks')
        .selectAll()
        .where('organization_id', '=', team.team)
        .orderBy('id')
        .execute(),
    }
  }

  async function withOrganizationLock(
    work: (holder: pg.PoolClient, pid: number, pending: Promise<Response>[]) => Promise<void>,
  ) {
    const holder = await owned.pool.connect()
    const pending: Promise<Response>[] = []
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT id FROM auth.organization WHERE id = $1 FOR UPDATE', [team.team])
      const result = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      const pid = result.rows[0]?.pid
      if (pid === undefined) throw new Error('Missing PostgreSQL backend PID')
      await work(holder, pid, pending)
      await holder.query('COMMIT')
    } finally {
      try {
        await holder.query('ROLLBACK')
      } finally {
        holder.release()
        await Promise.allSettled(pending)
      }
    }
    return Promise.all(pending)
  }

  function waitForOrganizationWaiters(pid: number, count: number) {
    return vi.waitFor(
      async () => {
        const { rows } = await owned.pool.query<{ waiting: number }>(
          `WITH RECURSIVE blocked(pid) AS (
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))
          UNION
          SELECT activity.pid FROM pg_stat_activity activity JOIN blocked
            ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
          WHERE activity.datname = current_database()
        )
        SELECT count(*)::int AS waiting FROM blocked JOIN pg_stat_activity USING (pid)
        WHERE query ~* 'auth"?\\."?organization' AND query ILIKE '%for update%'`,
          [pid],
        )
        expect(rows[0]?.waiting).toBe(count)
      },
      { timeout: 3000, interval: 15 },
    )
  }

  async function race(
    first: () => Promise<Response> | Response,
    second: () => Promise<Response> | Response,
  ) {
    const responses = await withOrganizationLock(async (_holder, pid, pending) => {
      pending.push(Promise.resolve(first()))
      await waitForOrganizationWaiters(pid, 1)
      pending.push(Promise.resolve(second()))
      await waitForOrganizationWaiters(pid, 2)
    })
    const [firstResponse, secondResponse] = responses
    if (!firstResponse || !secondResponse) throw new Error('Missing response from the lock race')
    return [firstResponse, secondResponse] as const
  }

  it('requires a current owner and refuses non-browser and wrong-team callers', async () => {
    const initial = await claimRows()
    const admin = await browser(team.admin)
    const member = await browser(team.member)
    const foreign = await browser(team.otherOwner, team.otherTeam)
    const key = await auth.api.createApiKey({
      body: { userId: team.owner, metadata: { organizationId: team.team, scope: 'full' } },
    })
    const nonOwnerRequests: [string, NonNullable<Parameters<typeof renew>[1]>][] = [
      ['admin', { who: admin }],
      ['member', { who: member }],
      ['foreign owner', { who: foreign }],
      ['missing session', { headers: { cookie: null } }],
      ['API key with owner session', { headers: { authorization: `Bearer ${key.key}` } }],
      ['SCIM token', { headers: { cookie: null, authorization: `Bearer ${enrollment.token}` } }],
      ['missing expected team', { headers: { 'x-expected-organization-id': null } }],
      ['mismatching expected team', { headers: { 'x-expected-organization-id': team.otherTeam } }],
    ]
    for (const [label, options] of nonOwnerRequests)
      await error(await renew(enrollment.input, options), 403, denied, label)

    expect(
      (await renew(enrollment.input, { headers: { origin: 'https://elsewhere.example.test' } }))
        .status,
    ).toBe(403)
    expect(
      (await renew(enrollment.input, { headers: { origin: null, referer: publicUrl } })).status,
    ).toBe(403)
    await error(
      await renew(enrollment.input, {
        organizationId: team.otherTeam,
        headers: { 'x-expected-organization-id': team.otherTeam },
      }),
      403,
      denied,
    )
    expect(await claimRows()).toEqual(initial)
    expect(await audit()).toEqual([])
  })

  it('refuses renewal after a proven owner is demoted', async () => {
    const proof = await prove()
    await db
      .updateTable('auth.member')
      .set({ role: 'admin' })
      .where('id', '=', team.ownerMember)
      .execute()
    await error(await retry(proof), 403, denied)
    expect(await attempt(proof.attemptId)).toEqual({ consumed_at: null })
    expect(await claimRows()).toEqual([enrollment.claim])
    expect(await audit()).toEqual([])
  })

  it('issues a new 48-hour ID, leaving invitations, blockers and mail budgets unchanged', async () => {
    await db
      .insertInto('auth.invitation')
      .values({
        inviterId: team.admin,
        organizationId: team.team,
        email: enrollment.mailbox,
        role: 'member',
        status: 'pending',
        expiresAt: at(600),
      })
      .execute()
    await db
      .insertInto('scim_membership_blocks')
      .values({
        organization_id: team.team,
        identity_email: 'blocked-other@example.test',
        source: 'local',
        kind: 'removal',
      })
      .execute()

    const proof = await prove()
    const effects = await deliveryEffects()
    const original = await entry()
    const before = await databaseClock(db)
    const response = await retry(proof)
    expect(response.status).toBe(204)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.text()).toBe('')
    const after = await databaseClock(db)
    const rows = await claimRows()
    expect(rows).toEqual([
      { ...enrollment.claim, invalidated_at: expect.anything() },
      {
        ...enrollment.scope,
        scim_user_id: enrollment.entry.id,
        purpose: 'sso_enrollment',
        work_email: enrollment.mailbox,
        id: expect.any(String),
        created_at: expect.anything(),
        expires_at: expect.anything(),
        invalidated_at: null,
        completed_at: null,
        invitation_id: null,
      },
    ])
    const successor = rows[1]
    if (!successor) throw new Error('Missing successor')
    expect(successor.id).not.toBe(enrollment.claim.id)

    const { rows: deadlines } = await sql`
      SELECT created_at BETWEEN ${before}::timestamptz AND ${after}::timestamptz AS from_db_clock,
        expires_at = created_at + interval '48 hours' AS exactly_48_hours
      FROM scim_user_claims WHERE id = ${successor.id}::uuid`.execute(db)
    expect(deadlines).toEqual([{ from_db_clock: true, exactly_48_hours: true }])
    expect(await entry()).toEqual(original)
    expect(await attempt(proof.attemptId)).toEqual({ consumed_at: expect.anything() })
    expect(await deliveryEffects()).toEqual(effects)
    expect(await audit()).toEqual([
      {
        actor_id: owner.userId,
        actor_type: 'user',
        credential_type: 'session',
        details: {},
        target_type: 'scim_user',
        target_id: enrollment.entry.id,
      },
    ])

    await error(await retry(proof), 409, unavailable)
    const successorInput = { ...enrollment.input, predecessorClaimId: successor.id }
    await error(await retry(proof, successorInput), 409, unavailable)
    await expiry(successor.id, -1)
    const freshAttempt = await challenge(await retry(proof, successorInput))
    expect(freshAttempt).not.toBe(proof.attemptId)
    expect(await attempt(freshAttempt)).toEqual({ consumed_at: null })
    expect(await claimRows()).toHaveLength(2)
    expect(await audit()).toHaveLength(1)
    expect(await deliveryEffects()).toEqual(effects)
  })

  it('waits through expiry and decides against the database clock after taking the lock', async () => {
    await expiry(enrollment.claim.id, 60)
    await error(await renew(), 409, unavailable)
    // With the original duration and creation timestamp fixed, the actual request waits
    // on the same organization lock past the deadline.
    await expiry(enrollment.claim.id, 1.2)
    const [response] = await withOrganizationLock(async (holder, pid, pending) => {
      pending.push(Promise.resolve(renew()))
      await waitForOrganizationWaiters(pid, 1)
      const { rows } = await holder.query<{ unexpired: boolean }>(
        'SELECT expires_at > clock_timestamp() AS unexpired FROM scim_user_claims WHERE id = $1',
        [enrollment.claim.id],
      )
      expect(rows).toEqual([{ unexpired: true }])
      await holder.query(
        'SELECT pg_sleep(GREATEST(EXTRACT(EPOCH FROM expires_at - clock_timestamp()), 0) + 0.01) FROM scim_user_claims WHERE id = $1',
        [enrollment.claim.id],
      )
    })
    if (!response) throw new Error('Missing renewal response after the lock wait')
    await challenge(response)
    expect(await claimRows()).toHaveLength(1)
    expect(await audit()).toEqual([])
  })

  it('commits exactly one successor when two independently proven owners race', async () => {
    await db
      .updateTable('auth.member')
      .set({ role: 'owner' })
      .where('id', '=', team.coOwnerMember)
      .execute()
    const coOwner = await browser(team.coOwner)
    const proofs = [await prove(), await prove(enrollment.input, coOwner)]
    const effects = await deliveryEffects()
    const responses = await withOrganizationLock(async (_holder, pid, pending) => {
      for (const proof of proofs) pending.push(Promise.resolve(retry(proof)))
      await waitForOrganizationWaiters(pid, 2)
    })
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 409])
    for (const [index, proof] of proofs.entries()) {
      const response = responses[index]
      if (!response) throw new Error('Missing competing renewal response')
      if (response.status === 204) {
        expect(await audit()).toEqual([expect.objectContaining({ actor_id: proof.userId })])
        expect(await attempt(proof.attemptId)).toEqual({ consumed_at: expect.anything() })
      } else {
        await error(response, 409, unavailable)
        expect(await attempt(proof.attemptId)).toEqual({ consumed_at: null })
      }
    }
    expect(await claimRows()).toHaveLength(2)
    expect(await deliveryEffects()).toEqual(effects)
  })

  it('refuses to reuse unconsumed proof for a superseded predecessor', async () => {
    await db
      .updateTable('auth.member')
      .set({ role: 'owner' })
      .where('id', '=', team.coOwnerMember)
      .execute()
    const coOwner = await browser(team.coOwner)
    const staleProof = await prove()
    const winningProof = await prove(enrollment.input, coOwner)
    expect((await retry(winningProof)).status).toBe(204)
    const successor = (await claimRows())[1]
    if (!successor) throw new Error('Missing successor')
    await expiry(successor.id, -1)

    await error(await retry(staleProof), 409, unavailable)
    const successorInput = { ...enrollment.input, predecessorClaimId: successor.id }
    expect(await challenge(await retry(staleProof, successorInput))).not.toBe(staleProof.attemptId)
    expect(await attempt(staleProof.attemptId)).toEqual({ consumed_at: null })
    expect(await claimRows()).toHaveLength(2)
    expect(await audit()).toEqual([expect.objectContaining({ actor_id: coOwner.userId })])
  })

  const directoryChanges = [
    ['deactivation', () => patch('active', false), 200, true],
    ['retirement', () => directory('DELETE'), 204, false],
    [
      'address correction',
      () => patch('emails[type eq "work"].value', `corrected@${enrollment.domain.name}`),
      200,
      false,
    ],
  ] as const

  it.each(directoryChanges)(
    'refuses a renewal queued behind directory %s',
    async (_name, change, status, unfinished) => {
      const proof = await prove()
      const [changed, renewal] = await race(change, () => retry(proof))
      expect(changed.status).toBe(status)
      await changed.body?.cancel()
      await error(renewal, 409, unavailable)
      expect(await claimRows()).toEqual([
        {
          ...enrollment.claim,
          invalidated_at: unfinished ? null : expect.anything(),
        },
      ])
      expect(await audit()).toEqual([])
      expect(await attempt(proof.attemptId)).toEqual({ consumed_at: null })
    },
  )

  it.each(directoryChanges)(
    'lets renewal commit before directory %s and applies the lifecycle change to its successor',
    async (_name, change, status, unfinished) => {
      const proof = await prove()
      const [renewal, changed] = await race(() => retry(proof), change)
      expect(renewal.status).toBe(204)
      expect(changed.status).toBe(status)
      await changed.body?.cancel()
      const rows = await claimRows()
      expect(rows).toEqual([
        { ...enrollment.claim, invalidated_at: expect.anything() },
        expect.objectContaining({
          id: expect.any(String),
          completed_at: null,
          invalidated_at: unfinished ? null : expect.anything(),
          purpose: 'sso_enrollment',
          work_email: enrollment.mailbox,
        }),
      ])
      expect(rows[1]?.id).not.toBe(enrollment.claim.id)
      expect(await attempt(proof.attemptId)).toEqual({ consumed_at: expect.anything() })
      expect(await audit()).toEqual([expect.objectContaining({ actor_id: proof.userId })])
    },
  )

  it('refuses stale admission revision in the directory off/on race', async () => {
    const proof = await prove()
    expect((await patch('active', false)).status).toBe(200)
    await error(await retry(proof), 409, unavailable)
    const [reactivation, renewal] = await race(
      () => patch('active', true),
      () => retry(proof),
    )
    expect(reactivation.status).toBe(200)
    await reactivation.body?.cancel()
    await error(renewal, 409, unavailable)
    expect(await entry()).toMatchObject({ active: true, admission_revision: 3 })
    expect(await claimRows()).toEqual([enrollment.claim])
    expect(await audit()).toEqual([])
    expect(await attempt(proof.attemptId)).toEqual({ consumed_at: null })
    const current = { ...enrollment.input, expectedAdmissionRevision: 3 }
    expect(await challenge(await retry(proof, current))).not.toBe(proof.attemptId)
  })

  it('keeps a still-current claim through directory deactivation and reactivation', async () => {
    await expiry(enrollment.claim.id, 3600)
    const claims = await claimRows()
    expect((await patch('active', false)).status).toBe(200)
    await error(
      await renew({ ...enrollment.input, expectedAdmissionRevision: 2 }),
      409,
      unavailable,
    )
    expect((await patch('active', true)).status).toBe(200)
    await error(
      await renew({ ...enrollment.input, expectedAdmissionRevision: 3 }),
      409,
      unavailable,
    )
    expect(await claimRows()).toEqual(claims)
    expect(await audit()).toEqual([])
  })

  it('refuses renewal of an expired claim for a deactivated entry at its current revision', async () => {
    await expiry(enrollment.claim.id, 3600)
    expect((await patch('active', false)).status).toBe(200)
    expect(await entry()).toMatchObject({ active: false, admission_revision: 2 })
    await expiry(enrollment.claim.id, -1)

    await error(
      await renew({ ...enrollment.input, expectedAdmissionRevision: 2 }),
      409,
      unavailable,
    )
    expect(await claimRows()).toHaveLength(1)
    expect(await audit()).toEqual([])
  })

  it('refuses a pending renewal after the same provider is cleared and rebound', async () => {
    const proof = await prove()
    const [renewal] = await withOrganizationLock(async (holder, pid, pending) => {
      pending.push(Promise.resolve(retry(proof)))
      await waitForOrganizationWaiters(pid, 1)
      await holder.query('UPDATE scim_connections SET sso_provider_id = NULL WHERE id = $1', [
        enrollment.scope.connection_id,
      ])
      await holder.query('UPDATE scim_connections SET sso_provider_id = $2 WHERE id = $1', [
        enrollment.scope.connection_id,
        enrollment.provider.id,
      ])
    })
    if (!renewal) throw new Error('Missing renewal after the provider rebind')
    await error(renewal, 409, unavailable)
    const current = { ...enrollment.input, expectedBindingRevision: 3 }
    expect(await challenge(await retry(proof, current))).not.toBe(proof.attemptId)
    expect(await claimRows()).toEqual([enrollment.claim])
    expect(await attempt(proof.attemptId)).toEqual({ consumed_at: null })
    expect(await audit()).toEqual([])
  })

  it('lets renewal commit before a binding clear while keeping the successor unattached', async () => {
    const proof = await prove()
    const bindingPath = `/api/v1/organizations/${team.team}/provisioning/sso-binding`
    const clear = (who: Browser, proofAttemptId?: string) =>
      sessionWrite(
        bindingPath,
        {
          providerId: null,
          expectedRevision: enrollment.input.expectedBindingRevision,
          proofAttemptId,
        },
        { method: 'PUT', who },
      )
    const clearProof = await proveChallenge(clear(owner), owner)
    const [renewal, binding] = await race(
      () => retry(proof),
      () => clear(clearProof, clearProof.attemptId),
    )
    expect(renewal.status).toBe(204)
    expect(binding.status).toBe(200)
    expect(await binding.json()).toEqual({
      connectionId: enrollment.scope.connection_id,
      providerId: null,
      revision: 2,
    })
    expect(await claimRows()).toEqual([
      { ...enrollment.claim, invalidated_at: expect.anything() },
      expect.objectContaining({
        completed_at: null,
        invalidated_at: null,
        purpose: 'sso_enrollment',
        work_email: enrollment.mailbox,
      }),
    ])
    expect(await entry()).toMatchObject({
      active: true,
      linked_user_id: null,
      linked_member_id: null,
    })
    expect(await attempt(proof.attemptId)).toEqual({ consumed_at: expect.anything() })
    expect(await attempt(clearProof.attemptId)).toEqual({ consumed_at: expect.anything() })
    expect(await audit()).toEqual([expect.objectContaining({ actor_id: proof.userId })])
  })

  it('refuses a live competitor, a mailbox blocker and a newly disallowed address', async () => {
    const proof = await prove()
    const competitor = await db
      .insertInto('scim_users')
      .values({
        ...enrollment.scope,
        user_name: randomUUID(),
        work_email: enrollment.mailbox,
        active: false,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const other = await db
      .insertInto('scim_user_claims')
      .values({
        ...enrollment.scope,
        scim_user_id: competitor.id,
        purpose: 'sso_enrollment',
        work_email: enrollment.mailbox.toUpperCase(),
        expires_at: sql`clock_timestamp() + interval '1 hour'`,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await error(await retry(proof), 409, unavailable)
    await expiry(other.id, -1)
    const blocker = await db
      .insertInto('scim_membership_blocks')
      .values({
        organization_id: team.team,
        identity_email: enrollment.mailbox,
        source: 'local',
        kind: 'removal',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await error(await retry(proof), 409, unavailable)
    await db
      .updateTable('scim_membership_blocks')
      .set({ cleared_at: sql`clock_timestamp()` })
      .where('id', '=', blocker.id)
      .execute()
    await error(
      await retry(
        proof,
        enrollment.input,
        instance({
          policy: { mode: 'closed', allowedDomains: [] },
        }),
      ),
      409,
      unavailable,
    )
    expect(await attempt(proof.attemptId)).toEqual({ consumed_at: null })
    expect(await claimRows()).toEqual([enrollment.claim])
    expect(await audit()).toEqual([])
    expect((await retry(proof)).status).toBe(204)
  })

  it.each(['invitation', 'retained_member_readmission', null])(
    'refuses an expired predecessor with purpose %s even without an invitation',
    async (purpose) => {
      const other = await db
        .insertInto('scim_users')
        .values({
          ...enrollment.scope,
          user_name: randomUUID(),
          work_email: enrollment.mailbox,
        })
        .returning(['id', 'admission_revision'])
        .executeTakeFirstOrThrow()
      const { expires_at, created_at, work_email } = enrollment.claim
      const values = {
        ...enrollment.scope,
        scim_user_id: other.id,
        expires_at,
        created_at,
        work_email,
      }
      const predecessor =
        purpose === null
          ? await db.transaction().execute((trx) => insertHistoricalScimClaim(trx, values))
          : await db
              .insertInto('scim_user_claims')
              .values({ ...values, purpose })
              .returningAll()
              .executeTakeFirstOrThrow()
      await error(
        await renew(
          {
            ...enrollment.input,
            predecessorClaimId: predecessor.id,
            expectedAdmissionRevision: other.admission_revision,
          },
          { entryId: other.id },
        ),
        409,
        unavailable,
      )
      expect(
        await db
          .selectFrom('scim_user_claims')
          .selectAll()
          .where('scim_user_id', '=', other.id)
          .execute(),
      ).toEqual([predecessor])
      expect(await audit()).toEqual([])
    },
  )

  it('does not renew on directory re-push or in any off state', async () => {
    const proof = await prove()
    const effects = await deliveryEffects()
    const replacement = {
      schemas: [SCIM_URN.user],
      userName: enrollment.entry.user_name,
      active: true,
      emails: [{ type: 'work', value: enrollment.mailbox, primary: true }],
    }
    expect((await directory('PUT', replacement)).status).toBe(200)
    const duplicate = await directory('POST', replacement, 'Users')
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toMatchObject({ scimType: 'uniqueness' })
    await error(
      await retry(proof, enrollment.input, instance({ scim: false })),
      404,
      'scim_resources_disabled',
    )
    await error(
      await retry(proof, enrollment.input, instance({ oidc: false })),
      404,
      'sso_disabled',
    )
    await error(
      await retry(proof, enrollment.input, instance({ fixture: false })),
      404,
      unavailable,
    )
    expect(await claimRows()).toEqual([enrollment.claim])
    expect(await audit()).toEqual([])
    expect(await attempt(proof.attemptId)).toEqual({ consumed_at: null })
    expect(await deliveryEffects()).toEqual(effects)
  })

  it('throttles the 31st renewal request in a minute with Retry-After', async () => {
    for (let count = 0; count < 30; count++) {
      await error(
        await renew({ ...enrollment.input, expectedAdmissionRevision: 900 }),
        409,
        unavailable,
      )
    }
    const refused = await renew()
    await error(refused, 429, 'rate_limited')
    const wait = Number(refused.headers.get('retry-after'))
    expect(wait).toBeGreaterThan(0)
    expect(wait).toBeLessThanOrEqual(60)
    expect(await claimRows()).toEqual([enrollment.claim])
    expect(await audit()).toEqual([])
  })

  it('answers globally disabled SSO before caller auth or renewal throttling', async () => {
    const target = instance({ oidc: false, saml: false })
    for (let count = 0; count <= 30; count++) {
      await error(
        await renew(enrollment.input, { target, headers: { cookie: null } }),
        404,
        'sso_disabled',
      )
    }
    expect(await claimRows()).toEqual([enrollment.claim])
    expect(await audit()).toEqual([])
  })
})
