import { randomBytes, randomUUID } from 'node:crypto'
import {
  createAuth,
  createAuthPool,
  createBrowserSession,
  createCallerResolver,
  type SignupPolicy,
} from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  at,
  claimedDomainValues,
  lapsedDomainValues,
  oidcProviderValues,
  type SsoFixture,
  ssoFixture,
} from '../../../packages/db/src/sso-storage-fixtures.ts'
import { createApp } from './app.ts'
import { provisioningTokenRoutes } from './routes/provisioning-tokens.ts'
import { scimSsoBindingRoutes } from './routes/scim-sso-binding.ts'
import { ssoDraftRoutes } from './routes/sso-drafts.ts'
import { scimDiscovery } from './scim-discovery-fixture.ts'
import type { SsoCapabilities } from './sso.ts'
import { sealSsoProviderConfiguration } from './sso-configuration.ts'
import {
  bindingCookieName,
  databaseClock,
  deliverMailboxProof,
  MAILBOX_PROOF_CONSUME_PATH,
  MAILBOX_PROOF_SEND_PATH,
  type MailboxProofEmailPayload,
  mailboxProofRoutes,
} from './sso-mailbox-proof.ts'

const databaseUrl = process.env.DATABASE_URL
const publicUrl = 'https://scim-sso-binding.example.test'
const secret = randomBytes(32).toString('base64url')
const configurationKey = randomBytes(32)
const signup = { mode: 'open', allowedDomains: [] } as const
const on = { ssoOidcEnabled: true, ssoSamlEnabled: false }
const settingOff = {
  ssoOidcEnabled: false,
  ssoSamlEnabled: false,
  ssoOperatorSetting: true,
}
const bindingPath = (team: string) => `/api/v1/organizations/${team}/provisioning/sso-binding`
const tokenPath = (team: string) => `/api/v1/organizations/${team}/provisioning-tokens`
const denied = 'team_management_access_denied'
const changed = 'scim_sso_binding_changed'
const unavailable = 'scim_sso_binding_provider_unavailable'

type App = ReturnType<typeof createApp>
type ClaimStatus = {
  claimId?: string
  scimUserId: string
  expectedAdmissionRevision?: number
  expiresAt: string
  status: string
  relatedScimUserIds: string[]
  renewable: boolean
}
type Binding = {
  connectionId: string | null
  providerId: string | null
  revision: number | null
  claims?: { items: ClaimStatus[]; nextCursor: string | null; providerAvailable: boolean }
}
type BindingInput = { providerId: string | null; expectedRevision: number; proofAttemptId?: string }
type Browser = { userId: string; sessionId: string; cookie: string }
type Proof = Browser & { attemptId: string }

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(await response.json()).toEqual({ error: code })
}

describe.skipIf(!databaseUrl)('SCIM-to-SSO provider binding HTTP', () => {
  let owned: TestDatabase
  let db: Db
  let authPool: ReturnType<typeof createAuthPool>
  let auth: ReturnType<typeof createAuth>
  let app: App
  let fixture: SsoFixture
  let owner: Browser
  let jobs: MailboxProofEmailPayload[]
  let proofClock: string | undefined

  beforeAll(async () => {
    owned = await createTestDatabase(databaseUrl as string, undefined, { tag: 'scim_sso_binding' })
    db = createDb(owned.pool)
    authPool = createAuthPool(owned.url, signup)
    auth = createAuth({
      pool: authPool,
      db,
      baseURL: publicUrl,
      secret,
      signup,
      scimResourcesEnabled: true,
      ssoCapabilities: on,
      mailer: { send: async () => expect.unreachable('Unexpected sign-in email') },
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
    const client = await owned.pool.connect()
    try {
      fixture = await ssoFixture(client)
    } finally {
      client.release()
    }
    proofClock = undefined
    jobs = []
    app = instance()
    owner = await browser(fixture.owner)
  })

  function instance(
    capabilities: SsoCapabilities = on,
    scimEnabled = true,
    explicitScimClaims = false,
    claimSignup: SignupPolicy = signup,
  ): App {
    return createApp({
      checkDb: async () => {},
      authHandler: auth.handler,
      resolveCaller: createCallerResolver({
        auth,
        db,
        ssoCapabilities: capabilities,
        scimResourcesEnabled: scimEnabled,
      }),
      publicUrl,
      scim: { db, enabled: scimEnabled, resources: scimDiscovery },
      ssoTeamReads: { db, capabilities },
      routes: [
        provisioningTokenRoutes({ db, enabled: scimEnabled }),
        scimSsoBindingRoutes({
          db,
          publicUrl,
          capabilities: { ...capabilities, scimResourcesEnabled: scimEnabled },
          explicitScimClaims,
          signup: claimSignup,
          now: async (trx) => proofClock ?? databaseClock(trx),
        }),
        ssoDraftRoutes({ db, capabilities, publicUrl, configurationKey }),
      ],
      ssoMailboxProof: mailboxProofRoutes({
        db,
        capabilities,
        queue: {
          async enqueue(_name, payload) {
            jobs.push(payload)
            return 'synthetic-mailbox-job'
          },
        },
      }),
    })
  }

  async function browser(userId: string, organizationId = fixture.team): Promise<Browser> {
    const issued = await db
      .transaction()
      .execute(async (trx) =>
        createBrowserSession(
          trx,
          { publicUrl, secret },
          { userId, organizationId, now: await databaseClock(trx), headers: new Headers() },
        ),
      )
    return { userId, sessionId: issued.id, cookie: issued.cookie.split(';')[0] as string }
  }

  function request(
    path: string,
    options: {
      method?: string
      who?: Browser
      body?: object
      headers?: Record<string, string | null>
      target?: App
    } = {},
  ) {
    const { method = 'GET', who = owner, body, headers, target = app } = options
    const requestHeaders = new Headers({
      origin: publicUrl,
      cookie: who.cookie,
      'content-type': 'application/json',
      'x-expected-organization-id': fixture.team,
    })
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (value === null) requestHeaders.delete(name)
      else requestHeaders.set(name, value)
    }
    return target.request(new URL(path, publicUrl), {
      method,
      headers: requestHeaders,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  }

  function put(body: BindingInput, who = owner, target = app) {
    return request(bindingPath(fixture.team), { method: 'PUT', who, body, target })
  }

  async function read(who = owner, target = app, cursor?: string | null): Promise<Binding> {
    const path = bindingPath(fixture.team)
    const response = await request(cursor ? `${path}?cursor=${cursor}` : path, { who, target })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    return (await response.json()) as Binding
  }

  async function challenge(
    response: Response,
    who: Browser,
    method: 'mailbox' | 'sso' = 'mailbox',
  ): Promise<Proof> {
    expect(response.status).toBe(403)
    const { attemptId, ...body } = (await response.json()) as { attemptId: string }
    expect(attemptId).toMatch(/^[\da-f-]{36}$/)
    expect(body).toEqual({
      error: 'sso_reauthentication_required',
      proofMethods: [method],
      expiresAt: expect.any(String),
    })
    const binding = response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${bindingCookieName(publicUrl)}=`))
    return {
      ...who,
      attemptId,
      cookie: binding ? `${who.cookie}; ${binding.split(';')[0]}` : who.cookie,
    }
  }

  async function mailbox(
    response: Response,
    who = owner,
    target = app,
    capabilities: SsoCapabilities = on,
  ): Promise<Proof> {
    const proof = await challenge(response, who)
    const sent = await request(MAILBOX_PROOF_SEND_PATH, {
      method: 'POST',
      body: { attemptId: proof.attemptId },
      who: proof,
      target,
    })
    expect(sent.status).toBe(202)
    const job = jobs.shift()
    expect(job?.attemptId).toBe(proof.attemptId)
    if (!job) throw new Error('Missing fake mailbox-proof job')
    let token: string | undefined
    await deliverMailboxProof(
      {
        capabilities,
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
    const verified = await request(MAILBOX_PROOF_CONSUME_PATH, {
      method: 'POST',
      body: { attemptId: proof.attemptId, token },
      who: proof,
      target,
    })
    expect(verified.status).toBe(200)
    expect(await verified.json()).toEqual({ status: 'proven' })
    return proof
  }

  async function provider(
    options: {
      team?: string
      enabled?: boolean
      domain?: 'verified' | 'expired' | 'failed'
      domainName?: string
    } = {},
  ) {
    const { team = fixture.team, enabled = true, domain = 'verified' } = options
    const values = oidcProviderValues(team)
    const { id } = await db.selectNoFrom(sql<string>`uuidv7()`.as('id')).executeTakeFirstOrThrow()
    await db
      .insertInto('sso_providers')
      .values({
        ...values,
        id,
        enabled,
        configuration: sealSsoProviderConfiguration(
          configurationKey,
          { organizationId: team, providerId: id, revision: 1 },
          JSON.stringify({
            issuer: values.issuer,
            clientId: values.client_id,
            clientSecret: 'synthetic-client-secret',
          }),
        ),
      })
      .execute()
    const domainValues =
      domain === 'expired'
        ? lapsedDomainValues(team, options.domainName)
        : claimedDomainValues(team, options.domainName)
    const claim = await db
      .insertInto('sso_domains')
      .values({
        ...domainValues,
        ...(domain === 'failed' && { last_check_outcome: 'failed' }),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('sso_provider_domains')
      .values({ organization_id: team, provider_id: id, domain_id: claim.id })
      .execute()
    return id
  }

  async function connection(organizationId = fixture.team, providerId: string | null = null) {
    const row = await db
      .insertInto('scim_connections')
      .values({ organization_id: organizationId, sso_provider_id: providerId })
      .returning('id')
      .executeTakeFirstOrThrow()
    return row.id
  }

  async function directoryEntry(
    connectionId: string,
    mailbox: string,
    options: {
      team?: string
      purpose?: 'invitation' | 'retained_member_readmission' | 'sso_enrollment'
      inactive?: boolean
      retired?: boolean
      expired?: boolean
      completed?: boolean
      invalidated?: boolean
    } = {},
  ) {
    const scope = { organization_id: options.team ?? fixture.team, connection_id: connectionId }
    const now = sql<Date>`clock_timestamp()`
    const { id: scimUserId } = await db
      .insertInto('scim_users')
      .values({
        ...scope,
        work_email: mailbox,
        user_name: randomUUID(),
        active: !options.inactive && !options.retired,
        retired_at: options.retired ? now : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const { id: claimId } = await db
      .insertInto('scim_user_claims')
      .values({
        ...scope,
        scim_user_id: scimUserId,
        work_email: mailbox,
        purpose: options.purpose ?? 'sso_enrollment',
        created_at: sql<Date>`${now} - interval '2 days'`,
        expires_at: options.expired
          ? sql<Date>`${now} - interval '1 hour'`
          : sql<Date>`${now} + interval '1 hour'`,
        completed_at: options.completed ? now : null,
        invalidated_at: options.invalidated ? now : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return { scimUserId, claimId }
  }

  async function invite(mailbox: string, role = 'member', inviterId = fixture.admin) {
    await db
      .insertInto('auth.invitation')
      .values({
        organizationId: fixture.team,
        email: mailbox,
        role,
        inviterId,
        status: 'pending',
        expiresAt: sql<Date>`clock_timestamp() + interval '1 hour'`,
      })
      .execute()
  }

  async function issueToken() {
    const response = await request(tokenPath(fixture.team), {
      method: 'POST',
      body: { name: 'Synthetic directory' },
    })
    expect(response.status).toBe(201)
    return (await response.json()) as { token: { id: string }; secret: string }
  }

  const consumption = (attemptId: string) =>
    db
      .selectFrom('sso_attempts')
      .select(['consumed_at', 'mailbox_proof_expires_at'])
      .where('id', '=', attemptId)
      .executeTakeFirstOrThrow()

  const audit = () =>
    db
      .selectFrom('audit_events')
      .select([
        'actor_id',
        'actor_type',
        'credential_id',
        'credential_type',
        'details',
        'target_id',
        'target_type',
      ])
      .where('organization_id', '=', fixture.team)
      .where('action', '=', 'scim_connection.sso_binding_changed')
      .orderBy('id')
      .execute()

  const auditEvent = (who: Browser, connectionId: string) => ({
    actor_id: who.userId,
    actor_type: 'user',
    credential_id: who.sessionId,
    credential_type: 'session',
    details: {},
    target_id: connectionId,
    target_type: 'scim_connection',
  })

  async function ready(body: BindingInput, who = owner, target = app) {
    const proof = await mailbox(await put(body, who, target), who, target)
    return { proof, input: { ...body, proofAttemptId: proof.attemptId } }
  }

  async function applied(
    response: Response,
    connectionId: string,
    providerId: string | null,
    revision: number,
  ) {
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ connectionId, providerId, revision })
  }

  it('scopes reads to verified active-team managers and writes to owners with a browser session', async () => {
    const providerId = await provider()
    const path = bindingPath(fixture.team)
    expect(await read()).toEqual({ connectionId: null, providerId: null, revision: null })
    const admin = await browser(fixture.admin)
    const member = await browser(fixture.member)
    const outsider = await browser(fixture.otherOwner, fixture.otherTeam)
    const personal = await browser(fixture.personalUser, fixture.personal)
    const credential = await issueToken()
    expect(await read(admin)).toEqual({
      connectionId: expect.any(String),
      providerId: null,
      revision: 1,
    })

    for (const who of [member, outsider, personal])
      await error(await request(path, { who }), 403, denied)
    await db
      .insertInto('auth.member')
      .values({
        organizationId: fixture.otherTeam,
        userId: owner.userId,
        role: 'owner',
        createdAt: new Date(),
      })
      .execute()
    await error(await request(bindingPath(fixture.otherTeam)), 403, denied)
    const input = { providerId, expectedRevision: 1 }
    await error(await put(input, admin), 403, denied)
    const crossOrigin = await request(path, {
      method: 'PUT',
      body: input,
      headers: { origin: 'https://foreign.example.test' },
    })
    expect(crossOrigin.status).toBe(403)
    for (const [target, headers] of [
      [path, { origin: null, referer: publicUrl }],
      [path, { 'x-expected-organization-id': null }],
      [path, { 'x-expected-organization-id': fixture.otherTeam }],
      [bindingPath(fixture.otherTeam), { 'x-expected-organization-id': fixture.otherTeam }],
    ] as const) {
      await error(await request(target, { method: 'PUT', body: input, headers }), 403, denied)
    }
    for (const method of ['GET', 'PUT']) {
      const body = method === 'PUT' ? input : undefined
      for (const cookie of ['', owner.cookie]) {
        await error(
          await request(path, {
            method,
            ...(body && { body }),
            headers: { authorization: `Bearer ${credential.secret}`, cookie },
          }),
          401,
          'unauthorized',
        )
      }
      await error(
        await request(path, {
          method,
          ...(body && { body }),
          headers: { authorization: '' },
        }),
        403,
        denied,
      )
    }
    await db
      .updateTable('auth.user')
      .set({ emailVerified: false })
      .where('id', '=', fixture.admin)
      .execute()
    await error(await request(path, { who: admin }), 403, denied)
    expect(await audit()).toEqual([])
    expect(
      await db
        .selectFrom('sso_attempts')
        .select('id')
        .where('organization_id', '=', fixture.team)
        .execute(),
    ).toEqual([])
  })

  it('pages private fixture claim status for verified managers of the expected team only', async () => {
    const fixtureApp = instance(on, true, true)
    const path = bindingPath(fixture.team)
    const admin = await browser(fixture.admin)
    const member = await browser(fixture.member)
    const otherOwner = await browser(fixture.otherOwner, fixture.otherTeam)
    expect(await read(admin, fixtureApp)).toEqual({
      connectionId: null,
      providerId: null,
      revision: null,
      claims: { items: [], nextCursor: null, providerAvailable: false },
    })

    const connectionId = await connection()
    const foreignConnectionId = await connection(fixture.otherTeam)
    const mailbox = 'foreign-match@example.test'
    await directoryEntry(foreignConnectionId, mailbox, { team: fixture.otherTeam })
    const supersededMailbox = 'superseded@example.test'
    const superseded = await directoryEntry(connectionId, supersededMailbox, { invalidated: true })
    await db
      .insertInto('scim_user_claims')
      .values({
        organization_id: fixture.team,
        connection_id: connectionId,
        scim_user_id: superseded.scimUserId,
        work_email: supersededMailbox,
        purpose: 'invitation',
        expires_at: sql<Date>`clock_timestamp() + interval '1 hour'`,
      })
      .execute()
    const entries = [await directoryEntry(connectionId, mailbox)]
    for (let index = 0; index < 27; index++)
      entries.push(await directoryEntry(connectionId, `private-${index}@example.test`))
    await directoryEntry(connectionId, 'retained@example.test', {
      purpose: 'retained_member_readmission',
    })
    await directoryEntry(connectionId, 'invitation@example.test', { purpose: 'invitation' })

    entries.sort((a, b) => a.scimUserId.localeCompare(b.scimUserId))
    const expected = entries.map(({ scimUserId }) => ({
      scimUserId,
      expiresAt: expect.any(String),
      status: 'pending',
      relatedScimUserIds: [],
      renewable: false,
    }))
    const first = await read(admin, fixtureApp)
    expect(first).toEqual({
      connectionId,
      providerId: null,
      revision: 1,
      claims: {
        items: expected.slice(0, 25),
        nextCursor: entries[24]?.scimUserId,
        providerAvailable: false,
      },
    })
    expect(await read(owner, fixtureApp, first.claims?.nextCursor)).toEqual({
      connectionId,
      providerId: null,
      revision: 1,
      claims: { items: expected.slice(25), nextCursor: null, providerAvailable: false },
    })

    for (const who of [member, otherOwner])
      await error(await request(path, { who, target: fixtureApp }), 403, denied)
    await error(await request(bindingPath(fixture.otherTeam), { target: fixtureApp }), 403, denied)
    await error(
      await request(path, {
        who: admin,
        headers: { 'x-expected-organization-id': fixture.otherTeam },
        target: fixtureApp,
      }),
      403,
      denied,
    )
    await error(
      await request(path, {
        who: admin,
        headers: { authorization: '' },
        target: fixtureApp,
      }),
      403,
      denied,
    )
    await error(
      await request(`${path}?cursor=invalid`, { who: admin, target: fixtureApp }),
      400,
      'invalid_request',
    )

    for (const target of [app, instance(on, false, true), instance(settingOff, true, true)])
      expect(await read(owner, target)).toEqual({ connectionId, providerId: null, revision: 1 })
    expect(await audit()).toEqual([])
  })

  it('derives current fixture claim states and safe renewal hints from the database clock', async () => {
    const fixtureApp = instance(on, true, true)
    const domainName = `claim-${randomUUID()}.example.com`
    const providerId = await provider({ domainName })
    const connectionId = await connection(fixture.team, providerId)
    const ordinaryMember = await db
      .selectFrom('auth.user')
      .select('email')
      .where('id', '=', fixture.member)
      .executeTakeFirstOrThrow()
    const privilegedMember = await db
      .selectFrom('auth.user')
      .select('email')
      .where('id', '=', fixture.coOwner)
      .executeTakeFirstOrThrow()
    const waiting = await directoryEntry(connectionId, ordinaryMember.email.toUpperCase())
    const protectedRole = await directoryEntry(connectionId, privilegedMember.email)
    const invited = await directoryEntry(connectionId, 'invited@example.test')
    await invite('invited@example.test')
    const duplicate = await directoryEntry(connectionId, 'duplicate@example.test')
    await invite('duplicate@example.test')
    await invite('duplicate@example.test')
    const outdated = await directoryEntry(connectionId, 'outdated@example.test')
    await invite('outdated@example.test', 'admin')
    const departed = await directoryEntry(connectionId, 'departed@example.test')
    await invite('departed@example.test', 'member', fixture.otherOwner)
    const inactive = await directoryEntry(connectionId, 'inactive@example.test', { inactive: true })
    const invalidated = await directoryEntry(connectionId, 'invalidated@example.test', {
      invalidated: true,
    })
    const retired = await directoryEntry(connectionId, 'retired@example.test', {
      retired: true,
      invalidated: true,
    })
    const completed = await directoryEntry(connectionId, 'completed@example.test', {
      completed: true,
      expired: true,
    })
    const renewable = await directoryEntry(connectionId, `renew@${domainName}`, { expired: true })
    for (const active of [false, true]) {
      await db
        .updateTable('scim_users')
        .set({ active })
        .where('id', '=', renewable.scimUserId)
        .execute()
    }
    const wrongDomain = await directoryEntry(connectionId, 'wrong-domain@example.com', {
      expired: true,
    })
    const blocked = await directoryEntry(connectionId, `blocked@${domainName}`, { expired: true })
    await db
      .insertInto('scim_membership_blocks')
      .values({
        organization_id: fixture.team,
        identity_email: `blocked@${domainName}`,
        source: 'local',
        kind: 'removal',
      })
      .execute()
    const competingMailbox = `competing@${domainName}`
    const competing = await directoryEntry(connectionId, competingMailbox)
    const rivals = []
    for (let index = 0; index < 4; index++)
      rivals.push(
        await directoryEntry(connectionId, competingMailbox, {
          inactive: true,
          purpose: 'invitation',
        }),
      )
    const expiredRival = await directoryEntry(connectionId, competingMailbox, { expired: true })

    proofClock = '2099-01-01T00:00:00.000Z'
    const { claims } = await read(owner, fixtureApp)
    expect(claims?.providerAvailable).toBe(true)
    const byUser = new Map(claims?.items.map((item) => [item.scimUserId, item]))
    for (const [entry, status, canRenew = false] of [
      [waiting, 'awaiting_member_confirmation'],
      [protectedRole, 'role_ineligible'],
      [invited, 'awaiting_invitation_acceptance'],
      [duplicate, 'resolve_duplicate_invitations'],
      [outdated, 'replace_invitation'],
      [departed, 'replace_invitation'],
      [inactive, 'directory_inactive'],
      [invalidated, 'invalidated'],
      [retired, 'retired'],
      [completed, 'completed'],
      [renewable, 'expired', true],
      [wrongDomain, 'expired'],
      [blocked, 'expired'],
      [competing, 'competing_directory_entries'],
      [expiredRival, 'expired'],
    ] as const) {
      expect(byUser.get(entry.scimUserId)).toEqual({
        scimUserId: entry.scimUserId,
        status,
        expiresAt: expect.any(String),
        relatedScimUserIds: expect.any(Array),
        renewable: canRenew,
        ...(canRenew && { claimId: entry.claimId, expectedAdmissionRevision: 3 }),
      })
    }
    expect(byUser.get(competing.scimUserId)?.relatedScimUserIds).toEqual(
      rivals
        .map(({ scimUserId }) => scimUserId)
        .sort()
        .slice(0, 2),
    )
    const admin = await browser(fixture.admin)
    expect(
      (await read(admin, fixtureApp)).claims?.items.find(
        ({ scimUserId }) => scimUserId === renewable.scimUserId,
      ),
    ).toEqual({
      scimUserId: renewable.scimUserId,
      expiresAt: expect.any(String),
      status: 'expired',
      relatedScimUserIds: [],
      renewable: true,
    })
    const closed = instance(on, true, true, { mode: 'closed', allowedDomains: [] })
    expect(
      (await read(owner, closed)).claims?.items.find(
        ({ scimUserId }) => scimUserId === renewable.scimUserId,
      )?.renewable,
    ).toBe(false)

    // A renewed entry has one visible successor and captures the exact revision used by renewal.
    await db
      .updateTable('scim_user_claims')
      .set({ invalidated_at: sql<Date>`clock_timestamp()` })
      .where('id', '=', renewable.claimId)
      .execute()
    await db
      .insertInto('scim_user_claims')
      .values({
        organization_id: fixture.team,
        connection_id: connectionId,
        scim_user_id: renewable.scimUserId,
        purpose: 'sso_enrollment',
        work_email: `renew@${domainName}`,
        expires_at: sql<Date>`clock_timestamp() + interval '48 hours'`,
      })
      .execute()
    expect(
      (await read(owner, fixtureApp)).claims?.items.filter(
        ({ scimUserId }) => scimUserId === renewable.scimUserId,
      ),
    ).toEqual([
      {
        scimUserId: renewable.scimUserId,
        expiresAt: expect.any(String),
        status: 'pending',
        relatedScimUserIds: [],
        renewable: false,
      },
    ])

    await db
      .updateTable('sso_domains')
      .set({ last_check_outcome: 'failed', last_checked_at: sql`clock_timestamp()` })
      .where('name', '=', domainName)
      .execute()
    expect((await read(owner, fixtureApp)).claims?.providerAvailable).toBe(false)
    expect(await audit()).toEqual([])
  })

  it('binds and clears with fresh input-bound proof, and preserves the decision through token rotation', async () => {
    const first = await provider()
    const second = await provider()
    const credential = await issueToken()
    const { connectionId } = await read()
    if (!connectionId) throw new Error('Token issuance did not create a SCIM connection')

    const set = await ready({ providerId: first, expectedRevision: 1 })
    const differentInput = await challenge(
      await put({ ...set.input, providerId: second }, set.proof),
      set.proof,
    )
    expect(differentInput.attemptId).not.toBe(set.proof.attemptId)
    const differentSession = await browser(fixture.owner)
    const bindingCookie = set.proof.cookie.slice(owner.cookie.length)
    differentSession.cookie += bindingCookie
    const copied = await challenge(await put(set.input, differentSession), differentSession)
    expect(copied.attemptId).not.toBe(set.proof.attemptId)
    expect((await consumption(set.proof.attemptId)).consumed_at).toBeNull()
    await applied(await put(set.input, set.proof), connectionId, first, 2)
    expect((await consumption(set.proof.attemptId)).consumed_at).not.toBeNull()
    await error(await put(set.input, set.proof), 409, changed)

    const rotation = await request(`${tokenPath(fixture.team)}/${credential.token.id}/rotate`, {
      method: 'POST',
      body: { overlapSeconds: 0 },
    })
    expect(rotation.status).toBe(200)
    expect(await read()).toEqual({ connectionId, providerId: first, revision: 2 })

    const stale = await ready({ providerId: null, expectedRevision: 2 })
    const deadline = (await consumption(stale.proof.attemptId)).mailbox_proof_expires_at
    if (!deadline) throw new Error('The mailbox proof has no expiry')
    proofClock = new Date(deadline.getTime() + 1).toISOString()
    const expired = await challenge(await put(stale.input, stale.proof), stale.proof)
    expect(expired.attemptId).not.toBe(stale.proof.attemptId)
    expect((await consumption(stale.proof.attemptId)).consumed_at).toBeNull()
    proofClock = undefined
    expect(await read()).toEqual({ connectionId, providerId: first, revision: 2 })

    const clear = await ready({ providerId: null, expectedRevision: 2 })
    await applied(await put(clear.input, clear.proof), connectionId, null, 3)
    const restore = await ready({ providerId: first, expectedRevision: 3 })
    await applied(await put(restore.input, restore.proof), connectionId, first, 4)
    const same = await ready({ providerId: first, expectedRevision: 4 })
    await applied(await put(same.input, same.proof), connectionId, first, 4)
    expect(await audit()).toEqual(Array.from({ length: 3 }, () => auditEvent(owner, connectionId)))
  })

  it('requires a fresh SSO step-up on an enforced team despite a current browser proof', async () => {
    const connectionId = await connection()
    const providerId = await provider()
    const mailboxOnly = await ready({ providerId, expectedRevision: 1 })
    const domain = await db
      .selectFrom('sso_provider_domains as pd')
      .innerJoin('sso_domains as d', 'd.id', 'pd.domain_id')
      .innerJoin('sso_providers as p', 'p.id', 'pd.provider_id')
      .select(['d.id', 'd.name', 'd.generation', 'p.issuer'])
      .where('pd.provider_id', '=', providerId)
      .executeTakeFirstOrThrow()
    const link = await db
      .insertInto('sso_identity_links')
      .values({
        organization_id: fixture.team,
        provider_id: providerId,
        user_id: owner.userId,
        issuer: domain.issuer,
        subject: 'synthetic-owner-subject',
        proven_email: `owner@${domain.name}`,
        email_proven_at: at(-60),
      })
      .returning(['id', 'generation'])
      .executeTakeFirstOrThrow()
    await db
      .insertInto('sso_browser_proofs')
      .values({
        organization_id: fixture.team,
        user_id: owner.userId,
        session_id: owner.sessionId,
        member_id: fixture.ownerMember,
        provider_id: providerId,
        link_id: link.id,
        link_generation: link.generation,
        trust_generation: 1,
        domain_id: domain.id,
        domain_generation: domain.generation,
        expires_at: at(300),
      })
      .execute()
    await db
      .insertInto('sso_policies')
      .values({ organization_id: fixture.team, require_sso: true })
      .execute()

    const stepUp = await challenge(
      await put(mailboxOnly.input, mailboxOnly.proof),
      mailboxOnly.proof,
      'sso',
    )
    expect(stepUp.attemptId).not.toBe(mailboxOnly.proof.attemptId)
    expect((await consumption(mailboxOnly.proof.attemptId)).consumed_at).toBeNull()
    expect(await read()).toEqual({ connectionId, providerId: null, revision: 1 })
    expect(await audit()).toEqual([])

    // OIDC protocol tests cover the signed freshness result. Record that result on this
    // exact attempt to test its consumption by the binding operation.
    const authenticatedAt = Date.parse(await databaseClock(db))
    await db
      .updateTable('sso_attempts')
      .set({
        step_up_provider_id: providerId,
        step_up_link_id: link.id,
        step_up_authenticated_at: new Date(authenticatedAt).toISOString(),
        step_up_proof_expires_at: new Date(authenticatedAt + 240_000).toISOString(),
        step_up_trust_generation: 1,
      })
      .where('id', '=', stepUp.attemptId)
      .execute()
    await applied(
      await put({ ...mailboxOnly.input, proofAttemptId: stepUp.attemptId }, stepUp),
      connectionId,
      providerId,
      2,
    )
    expect((await consumption(stepUp.attemptId)).consumed_at).not.toBeNull()
    expect(await audit()).toEqual([auditEvent(owner, connectionId)])
  })

  it('refuses unavailable providers before issuing proof and allows trust reduction with SSO off', async () => {
    const connectionId = await connection()
    const eligible = await provider()
    const foreign = await provider({ team: fixture.otherTeam })
    const disabled = await provider({ enabled: false })
    const expired = await provider({ domain: 'expired' })
    const failed = await provider({ domain: 'failed' })
    for (const providerId of [foreign, disabled, randomUUID()])
      await error(await put({ providerId, expectedRevision: 1 }), 409, unavailable)
    for (const providerId of [expired, failed])
      await error(await put({ providerId, expectedRevision: 1 }), 409, 'sso_domain_unverified')

    const off = instance(settingOff)
    await error(
      await put({ providerId: eligible, expectedRevision: 1 }, owner, off),
      404,
      'sso_disabled',
    )
    expect(await audit()).toEqual([])
    const losesVerification = await ready({ providerId: eligible, expectedRevision: 1 })
    await db
      .updateTable('sso_domains')
      .set({ last_check_outcome: 'failed', last_checked_at: sql`clock_timestamp()` })
      .where(
        'id',
        'in',
        db
          .selectFrom('sso_provider_domains')
          .select('domain_id')
          .where('provider_id', '=', eligible),
      )
      .execute()
    await error(
      await put(losesVerification.input, losesVerification.proof),
      409,
      'sso_domain_unverified',
    )
    expect((await consumption(losesVerification.proof.attemptId)).consumed_at).toBeNull()
    const replacement = await provider()
    const set = await ready({ providerId: replacement, expectedRevision: 1 })
    await applied(await put(set.input, set.proof), connectionId, replacement, 2)
    const bothOff = instance(settingOff, false)
    expect(await read(owner, bothOff)).toEqual({
      connectionId,
      providerId: replacement,
      revision: 2,
    })
    const body = { providerId: null, expectedRevision: 2 }
    const clear = await mailbox(await put(body, owner, bothOff), owner, bothOff, settingOff)
    await applied(
      await put({ ...body, proofAttemptId: clear.attemptId }, clear, bothOff),
      connectionId,
      null,
      3,
    )
  })

  it('rejects proof at an earlier binding revision after a rebind or provider retirement', async () => {
    const connectionId = await connection()
    const first = await provider()
    const second = await provider()
    const set = await ready({ providerId: first, expectedRevision: 1 })
    await applied(await put(set.input, set.proof), connectionId, first, 2)
    const old = await ready({ providerId: null, expectedRevision: 2 })
    const rebind = await ready({ providerId: second, expectedRevision: 2 })
    await applied(await put(rebind.input, rebind.proof), connectionId, second, 3)
    await error(await put(old.input, old.proof), 409, changed)
    expect((await consumption(old.proof.attemptId)).consumed_at).toBeNull()

    const beforeRetirement = await ready({ providerId: null, expectedRevision: 3 })
    const deletion = { method: 'DELETE', body: { expectedRevision: 1 } } as const
    const retirePath = `/api/v1/team/sso/providers/${second}`
    const retire = await mailbox(await request(retirePath, deletion))
    const retired = await request(retirePath, {
      ...deletion,
      who: retire,
      body: { ...deletion.body, proofAttemptId: retire.attemptId },
    })
    expect(retired.status).toBe(200)
    expect(await retired.json()).toEqual({ deleted: true })
    expect(await read()).toEqual({ connectionId, providerId: null, revision: 4 })
    await error(await put(beforeRetirement.input, beforeRetirement.proof), 409, changed)
    expect((await consumption(beforeRetirement.proof.attemptId)).consumed_at).toBeNull()
    await error(await put({ providerId: second, expectedRevision: 4 }), 409, unavailable)
    expect(await audit()).toEqual(Array.from({ length: 3 }, () => auditEvent(owner, connectionId)))
  })

  it('commits exactly one of two independently proven owner writes queued at the same revision', async () => {
    const connectionId = await connection()
    const secondOwner = await createTestUser(db)
    await db
      .insertInto('auth.member')
      .values({
        userId: secondOwner.id,
        organizationId: fixture.team,
        role: 'owner',
        createdAt: new Date(),
      })
      .execute()
    const coOwner = await browser(secondOwner.id)
    const first = await provider()
    const second = await provider()
    const contenders = [
      await ready({ providerId: first, expectedRevision: 1 }),
      await ready({ providerId: second, expectedRevision: 1 }, coOwner),
    ]
    const holder = await owned.pool.connect()
    const pending: Promise<Response>[] = []
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT id FROM auth.organization WHERE id = $1 FOR UPDATE', [
        fixture.team,
      ])
      const {
        rows: [blocker],
      } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      for (const { input, proof } of contenders) pending.push(Promise.resolve(put(input, proof)))
      await vi.waitFor(
        async () => {
          const {
            rows: [locks],
          } = await owned.pool.query<{ waiting: number }>(
            `WITH RECURSIVE blocked(pid) AS (
             SELECT pid FROM pg_stat_activity
             WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))
             UNION
             SELECT activity.pid FROM pg_stat_activity activity JOIN blocked
               ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
             WHERE activity.datname = current_database()
           )
           SELECT count(*)::int AS waiting
           FROM blocked JOIN pg_stat_activity USING (pid)
           WHERE query ~* 'auth"?\\."?organization' AND query ILIKE '%for update%'`,
            [blocker?.pid],
          )
          expect(locks?.waiting).toBe(2)
        },
        { timeout: 3000, interval: 15 },
      )
    } finally {
      try {
        await holder.query('ROLLBACK')
      } finally {
        holder.release()
        await Promise.allSettled(pending)
      }
    }

    const responses = await Promise.all(pending)
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409])
    const winners = []
    for (const [index, { proof, input }] of contenders.entries()) {
      const response = responses[index]
      if (!response) throw new Error('Missing response from the organization-lock waiter')
      if (response.status === 200) {
        winners.push(auditEvent(proof, connectionId))
        await applied(response, connectionId, input.providerId, 2)
        expect(await read()).toEqual({ connectionId, providerId: input.providerId, revision: 2 })
        expect((await consumption(proof.attemptId)).consumed_at).not.toBeNull()
      } else {
        await error(response, 409, changed)
        expect((await consumption(proof.attemptId)).consumed_at).toBeNull()
      }
    }
    expect(await audit()).toEqual(winners)
  }, 15_000)
})
