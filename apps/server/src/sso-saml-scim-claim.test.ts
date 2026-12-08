import { randomBytes, randomUUID } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'
import {
  createAuth,
  createAuthPool,
  createBrowserSession,
  createCallerResolver,
  createScimToken,
} from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { DOMParser } from '@xmldom/xmldom'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { SignedXml } from 'xml-crypto'
import {
  at,
  claimedDomainValues,
  oidcProviderValues,
  samlProviderValues,
  ssoFixture,
} from '../../../packages/db/src/sso-storage-fixtures.ts'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { SCIM_URN } from './scim-discovery.ts'
import { productionAppOptions, productionAuthOptions, productionSsoCapabilities } from './server.ts'
import { sealSsoProviderConfiguration } from './sso-configuration.ts'
import {
  databaseClock,
  deliverMailboxProof,
  MAILBOX_PROOF_CONSUME_PATH,
  MAILBOX_PROOF_SEND_PATH,
  MailboxProofEmailPayload,
} from './sso-mailbox-proof.ts'
import { samlSigningIdentity } from './sso-saml-fixtures.ts'
import { SAML_COMPLETE_PATH } from './sso-saml-state.ts'

const databaseUrl = process.env.DATABASE_URL
const publicUrl = 'https://hourmere.example.test'
const idpOrigin = 'https://idp.example.com'
const secret = randomBytes(32).toString('base64url')
const configurationKey = randomBytes(32)
const signup = { mode: 'open', allowedDomains: [] } as const
const claimInput = { claimIntent: 'scim_enrollment' }
const signInPath = '/api/auth/sign-in/sso'
const linkPath = (id: string) => `/api/v1/team/sso/providers/${id}/link`
const bindingPath = (team: string) => `/api/v1/organizations/${team}/provisioning/sso-binding`
const genericError = '/sign-in?error=unable_to_create_session'
const bindingCookie = '__Host-hourmere.sso_binding='
const sessionCookie = '__Secure-better-auth.session_token='
const samlAssertion = 'urn:oasis:names:tc:SAML:2.0:assertion'
const samlProtocol = 'urn:oasis:names:tc:SAML:2.0:protocol'

type Provider = { id: string; issuer: string; subject: string }
type App = ReturnType<typeof createApp>
type Rollout = { scim?: boolean; saml?: boolean; oidc?: boolean }

function cookiesFrom(response: Response) {
  return response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0] ?? '')
}

function mergeCookies(...groups: string[][]) {
  const all = groups.flat()
  return [...new Map(all.map((cookie) => [cookie.split('=', 1)[0], cookie])).values()]
}

function expectRefusedAcs(response: Response) {
  expect(response.status).toBe(303)
  expect(response.headers.get('location')).toBe(genericError)
  expect(response.headers.getSetCookie()).toEqual([])
}

async function expectError(response: Response, status: number, error: string) {
  expect(response.status).toBe(status)
  expect(await response.json()).toMatchObject({ error })
  expect(cookiesFrom(response).some((cookie) => cookie.startsWith(sessionCookie))).toBe(false)
}

describe.skipIf(!databaseUrl)('SAML directory claim release', () => {
  let owned: TestDatabase
  let db: Db
  let authPool: ReturnType<typeof createAuthPool>
  let idp: ReturnType<typeof samlSigningIdentity>

  beforeAll(async () => {
    owned = await createTestDatabase(databaseUrl as string, undefined, { tag: 'saml_scim_claim' })
    db = createDb(owned.pool)
    authPool = createAuthPool(owned.url, signup)
    idp = samlSigningIdentity(new URL(idpOrigin).hostname)
  })

  afterAll(async () => {
    try {
      await authPool?.end()
    } finally {
      await owned?.drop()
    }
  })

  function instance({ scim = true, saml = true, oidc = false }: Rollout = {}) {
    const config = loadConfig({
      DATABASE_URL: owned.url,
      BETTER_AUTH_SECRET: secret,
      PUBLIC_URL: publicUrl,
      SSO_ENCRYPTION_KEY: configurationKey.toString('base64'),
      SIGNUP: 'open',
      SCIM_PROVISIONING_ENABLED: String(scim),
      SSO_OIDC_ENABLED: String(oidc),
      SSO_SAML_ENABLED: String(saml),
    })
    const unexpected = async (): Promise<never> => {
      throw new Error('Unexpected collaborator in SAML directory claim fixture')
    }
    const invitationMailLimits = { secret }
    const auth = createAuth(
      productionAuthOptions({
        config,
        pool: authPool,
        db,
        mailer: { send: unexpected },
        invitationDelivery: {
          db,
          queue: {
            enqueue: unexpected,
            retireExpiredInvitationEmailJobs: unexpected,
            hasLiveInvitationEmailJob: unexpected,
          },
        },
        invitationMailLimits,
        jobs: { enqueue: unexpected },
      }),
    )
    const capabilities = productionSsoCapabilities(config)
    const mailboxJobs: MailboxProofEmailPayload[] = []
    const app = createApp(
      productionAppOptions({
        config,
        db,
        auth,
        resolveCaller: createCallerResolver({ auth, db, ssoCapabilities: capabilities }),
        resolveMcpOAuth: unexpected,
        checkDb: unexpected,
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
            mailboxJobs.push(MailboxProofEmailPayload.parse(payload))
            return 'synthetic-saml-proof-mail'
          },
        },
        scimMappingNotices: { enqueue: unexpected },
        enqueueScimInvitation: unexpected,
      }),
    )
    return {
      app,
      mailboxJobs,
      capabilities,
    }
  }

  async function seedProvider(
    team: string,
    domain: string,
    protocol: 'saml' | 'oidc' = 'saml',
  ): Promise<Provider> {
    const { id } = await db.selectNoFrom(sql<string>`uuidv7()`.as('id')).executeTakeFirstOrThrow()
    const values = protocol === 'saml' ? samlProviderValues(team) : oidcProviderValues(team)
    await db
      .insertInto('sso_providers')
      .values({
        ...values,
        id,
        enabled: true,
        ...(protocol === 'saml' && {
          configuration: sealSsoProviderConfiguration(
            configurationKey,
            { organizationId: team, providerId: id, revision: 1 },
            JSON.stringify({
              ssoEndpoint: `${idpOrigin}/saml`,
              signingCertificates: [idp.pem],
            }),
          ),
        }),
      })
      .execute()
    await db
      .insertInto('sso_provider_domains')
      .values({ organization_id: team, provider_id: id, domain_id: domain })
      .execute()
    return { id, issuer: values.issuer, subject: `synthetic-subject-${randomUUID()}` }
  }

  async function browserSession(team: string, userId: string) {
    const session = await db.transaction().execute(async (trx) =>
      createBrowserSession(
        trx,
        { publicUrl, secret },
        {
          userId,
          organizationId: team,
          now: await databaseClock(trx),
          signInSource: 'mailbox',
          headers: new Headers(),
        },
      ),
    )
    return { id: session.id, cookies: [session.cookie.split(';', 1)[0] ?? ''] }
  }

  async function fixture(options: Rollout = {}) {
    const instanceForTest = instance(options)
    const client = await owned.pool.connect()
    const people = await ssoFixture(client).finally(() => client.release())
    const { team, member, owner } = people
    const domainName = `team-${randomUUID().slice(0, 8)}.example.com`
    const email = `member@${domainName}`
    await db.updateTable('auth.user').set({ email }).where('id', '=', member).execute()
    const domain = await db
      .insertInto('sso_domains')
      .values(claimedDomainValues(team, domainName))
      .returning('id')
      .executeTakeFirstOrThrow()
    const provider = await seedProvider(team, domain.id)
    const actor = await browserSession(team, member)
    const manager = await browserSession(team, owner)
    const issued = await createScimToken(db, {
      userId: owner,
      organizationId: team,
      sessionId: manager.id,
      name: 'Synthetic directory',
    })
    const setBinding = async (id: string | null) =>
      db
        .updateTable('scim_connections')
        .set({ sso_provider_id: id })
        .where('organization_id', '=', team)
        .returning('sso_binding_revision')
        .executeTakeFirstOrThrow()
    await setBinding(provider.id)

    const directory = (path: string, body?: object, app = instanceForTest.app) =>
      app.request(new URL(`/scim/v2/${team}/${path}`, publicUrl), {
        method: body ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${issued.secret}`,
          'content-type': 'application/scim+json',
        },
        ...(body && { body: JSON.stringify(body) }),
      })
    const created = await directory('Users', {
      schemas: [SCIM_URN.user],
      userName: email,
      emails: [{ type: 'work', value: email }],
      active: true,
    })
    expect(created.status).toBe(201)
    const projection = (await created.json()) as { id: string }
    const claim = await db
      .selectFrom('scim_user_claims')
      .select(['id', 'purpose', 'invitation_id'])
      .where('scim_user_id', '=', projection.id)
      .executeTakeFirstOrThrow()
    expect(claim).toMatchObject({ purpose: 'sso_enrollment', invitation_id: null })
    return {
      ...instanceForTest,
      people,
      domainId: domain.id,
      provider,
      actor,
      manager,
      email,
      claim,
      projection,
      directory,
      setBinding,
    }
  }

  type Scenario = Awaited<ReturnType<typeof fixture>>

  function json(
    app: App,
    team: string,
    path: string,
    cookies: string[],
    body: object,
    method = 'POST',
  ) {
    return app.request(new URL(path, publicUrl), {
      method,
      headers: {
        origin: publicUrl,
        cookie: cookies.join('; '),
        'content-type': 'application/json',
        'X-Expected-Organization-Id': team,
      },
      body: JSON.stringify(body),
    })
  }

  async function prove(f: Scenario, response: Response, cookies: string[]) {
    expect(response.status).toBe(403)
    const challenge = (await response.json()) as { attemptId: string }
    expect(challenge).toMatchObject({
      error: 'sso_reauthentication_required',
      proofMethods: ['mailbox'],
      attemptId: expect.any(String),
    })
    const browser = mergeCookies(cookies, cookiesFrom(response))
    const { attemptId } = challenge
    const accepted = await json(f.app, f.people.team, MAILBOX_PROOF_SEND_PATH, browser, {
      attemptId,
    })
    expect(accepted.status).toBe(202)
    const job = f.mailboxJobs.shift()
    if (!job) throw new Error('Expected one synthetic mailbox proof job')
    let proofToken: string | undefined
    await deliverMailboxProof(
      {
        db,
        capabilities: f.capabilities,
        publicUrl,
        secret,
        mailMaxPerHour: 0,
        signInMailMaxPerHour: 20,
        mailer: {
          async send(message) {
            proofToken = /[#&]token=([A-Za-z0-9_-]{43})/.exec(message.text ?? '')?.[1]
          },
        },
      },
      job,
    )
    if (!proofToken) throw new Error('Expected one synthetic mailbox proof delivery')
    const consumed = await json(f.app, f.people.team, MAILBOX_PROOF_CONSUME_PATH, browser, {
      attemptId,
      token: proofToken,
    })
    expect(consumed.status).toBe(200)
    return { attemptId, cookies: browser }
  }

  function link(f: Scenario, cookies: string[], input: object = claimInput, app = f.app) {
    return json(app, f.people.team, linkPath(f.provider.id), cookies, input)
  }

  async function linkAfterProof(
    f: Scenario,
    { input = claimInput, cookies = f.actor.cookies }: { input?: object; cookies?: string[] } = {},
  ) {
    const proof = await prove(f, await link(f, cookies, input), cookies)
    return {
      response: await link(f, proof.cookies, { ...input, proofAttemptId: proof.attemptId }),
      cookies: proof.cookies,
    }
  }

  async function readAuthnRequest(response: Response, cookies: string[] = []) {
    expect(response.status).toBe(200)
    const { url } = (await response.json()) as { url: string }
    const redirect = new URL(url)
    const relayState = redirect.searchParams.get('RelayState')
    const encoded = redirect.searchParams.get('SAMLRequest')
    if (!relayState || !encoded) throw new Error('Expected an SP-initiated SAML request')
    const xml = inflateRawSync(Buffer.from(encoded, 'base64')).toString('utf8')
    const request = new DOMParser().parseFromString(xml, 'application/xml').documentElement
    const id = request?.getAttribute('ID')
    const recipient = request?.getAttribute('AssertionConsumerServiceURL')
    const audience = request?.getElementsByTagNameNS(samlAssertion, 'Issuer')[0]?.textContent
    if (!id || !recipient || !audience) throw new Error('Expected bound SAML request fields')
    return {
      id,
      relayState,
      audience,
      recipient,
      cookies: mergeCookies(cookies, cookiesFrom(response)),
    }
  }

  async function startClaim(f: Scenario, input: object = claimInput) {
    const started = await linkAfterProof(f, { input })
    return readAuthnRequest(started.response, started.cookies)
  }

  async function signedAssertion(
    attempt: Awaited<ReturnType<typeof readAuthnRequest>>,
    provider: Provider,
    email: string,
  ) {
    const issued = Temporal.Instant.from(await databaseClock(db))
    const deadline = issued.add({ seconds: 300 })
    const assertion = `<saml:Assertion xmlns:saml="${samlAssertion}" ID="_${randomUUID()}" Version="2.0" IssueInstant="${issued}">
      <saml:Issuer>${provider.issuer}</saml:Issuer>
      <saml:Subject>
        <saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">${provider.subject}</saml:NameID>
        <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
          <saml:SubjectConfirmationData InResponseTo="${attempt.id}" Recipient="${attempt.recipient}" NotOnOrAfter="${deadline}"/>
        </saml:SubjectConfirmation>
      </saml:Subject>
      <saml:Conditions NotBefore="${issued.subtract({ seconds: 1 })}" NotOnOrAfter="${deadline}">
        <saml:AudienceRestriction><saml:Audience>${attempt.audience}</saml:Audience></saml:AudienceRestriction>
      </saml:Conditions>
      <saml:AuthnStatement AuthnInstant="${issued}"/>
      <saml:AttributeStatement>
        <saml:Attribute Name="email"><saml:AttributeValue>${email}</saml:AttributeValue></saml:Attribute>
      </saml:AttributeStatement>
    </saml:Assertion>`
    const canonicalizationAlgorithm = 'http://www.w3.org/2001/10/xml-exc-c14n#'
    const signer = new SignedXml({
      privateKey: idp.privateKey,
      signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
      canonicalizationAlgorithm,
    })
    signer.addReference({
      xpath: "//*[local-name(.)='Assertion']",
      digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
      transforms: [
        'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
        canonicalizationAlgorithm,
      ],
    })
    signer.computeSignature(assertion, {
      location: { reference: "//*[local-name(.)='Issuer']", action: 'after' },
    })
    const response = `<samlp:Response xmlns:samlp="${samlProtocol}" ID="_${randomUUID()}" Version="2.0" IssueInstant="${issued}" Destination="${attempt.recipient}" InResponseTo="${attempt.id}">
      <saml:Issuer xmlns:saml="${samlAssertion}">${provider.issuer}</saml:Issuer>
      <samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>
      ${signer.getSignedXml()}
    </samlp:Response>`
    return new URLSearchParams({
      RelayState: attempt.relayState,
      SAMLResponse: Buffer.from(response).toString('base64'),
    })
  }

  function acs(app: App, provider: Provider, body: URLSearchParams) {
    return app.request(new URL(`/api/auth/sso/saml2/sp/acs/${provider.id}`, publicUrl), {
      method: 'POST',
      headers: { origin: idpOrigin },
      body,
    })
  }

  function pending(
    response: Response,
    attempt: Awaited<ReturnType<typeof readAuthnRequest>>,
    intent: string | null,
  ) {
    expect(response.status).toBe(303)
    const location = new URL(response.headers.get('location') ?? '', publicUrl)
    expect(location.pathname).toBe(SAML_COMPLETE_PATH)
    expect(location.searchParams.get('intent')).toBe(intent)
    const id = location.searchParams.get('attemptId')
    if (!id) throw new Error('Expected a pending completion handle')
    expect(response.headers.getSetCookie()).toHaveLength(1)
    expect(response.headers.getSetCookie()[0]).toContain('HttpOnly')
    expect(cookiesFrom(response).some((cookie) => cookie.startsWith(sessionCookie))).toBe(false)
    return { id, location, cookies: mergeCookies(attempt.cookies, cookiesFrom(response)) }
  }

  async function stage(
    f: Scenario,
    attempt: Awaited<ReturnType<typeof readAuthnRequest>>,
    intent: string | null = 'scim_enrollment',
  ) {
    return pending(
      await acs(f.app, f.provider, await signedAssertion(attempt, f.provider, f.email)),
      attempt,
      intent,
    )
  }

  function complete(
    app: App,
    staged: ReturnType<typeof pending>,
    {
      cookies = staged.cookies,
      intent = staged.location.searchParams.get('intent'),
      origin = publicUrl,
    } = {},
  ) {
    const body = new URLSearchParams({ attemptId: staged.id })
    if (intent) body.set('intent', intent)
    return app.request(new URL(SAML_COMPLETE_PATH, publicUrl), {
      method: 'POST',
      headers: { origin, cookie: cookies.join('; ') },
      body,
    })
  }

  const attachment = (f: Scenario) =>
    db
      .selectFrom('scim_user_claims as claim')
      .innerJoin('scim_users as entry', 'entry.id', 'claim.scim_user_id')
      .select(['entry.linked_user_id', 'entry.linked_member_id', 'claim.completed_at'])
      .where('claim.id', '=', f.claim.id)
      .executeTakeFirstOrThrow()
  const unattached = { linked_user_id: null, linked_member_id: null, completed_at: null }
  const links = (f: Scenario) =>
    db
      .selectFrom('sso_identity_links')
      .select(['id', 'subject', 'user_id', 'issuer'])
      .where('provider_id', '=', f.provider.id)
      .where('retired_at', 'is', null)
      .execute()
  const journal = (f: Scenario) =>
    db
      .selectFrom('audit_events')
      .select(['action', 'target_id', 'credential_id', 'details'])
      .where('organization_id', '=', f.people.team)
      .where('action', 'in', ['sso_link.linked', 'scim_user.claimed'])
      .orderBy('occurred_at')
      .orderBy('id')
      .execute()

  async function seedLink(f: Scenario, provider = f.provider) {
    return db
      .insertInto('sso_identity_links')
      .values({
        organization_id: f.people.team,
        provider_id: provider.id,
        user_id: f.people.member,
        issuer: provider.issuer,
        subject: provider.subject,
        proven_email: f.email,
        email_proven_at: at(-60),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
  }

  it('attaches the existing member only after the original browser confirms the signed subject', async () => {
    const f = await fixture()
    const attempt = await startClaim(f, { ...claimInput, scimUserId: f.projection.id })
    const assertion = await signedAssertion(attempt, f.provider, f.email)
    const staged = pending(await acs(f.app, f.provider, assertion), attempt, 'scim_enrollment')

    const consent = await f.app.request(staged.location, {
      headers: { 'accept-language': 'en', cookie: staged.cookies.join('; ') },
    })
    expect(consent.status).toBe(200)
    const consentForm = await consent.text()
    expect(consentForm).toContain('Confirm directory attachment')
    expect(consentForm).toContain(
      'Your directory can suspend or remove your membership in this team.',
    )
    expect(consentForm).toContain('name="intent" value="scim_enrollment"')
    const translated = await f.app.request(staged.location, {
      headers: { 'accept-language': 'zh-CN', cookie: staged.cookies.join('; ') },
    })
    expect(translated.status).toBe(200)
    expect(await translated.text()).toContain('确认关联目录')
    expect(await attachment(f)).toEqual(unattached)
    expect(await links(f)).toEqual([])
    expect(await journal(f)).toEqual([])

    expectRefusedAcs(await acs(f.app, f.provider, assertion))
    const newSession = await browserSession(f.people.team, f.people.member)
    await expectError(
      await complete(f.app, staged, {
        cookies: mergeCookies(staged.cookies, [
          `${bindingCookie}${randomBytes(32).toString('base64url')}`,
        ]),
      }),
      400,
      'sso_saml_completion_invalid',
    )
    await expectError(
      await complete(f.app, staged, { cookies: mergeCookies(staged.cookies, newSession.cookies) }),
      400,
      'sso_saml_completion_invalid',
    )
    await expectError(
      await complete(f.app, staged, { intent: 'link' }),
      400,
      'sso_saml_completion_invalid',
    )
    await expectError(await complete(f.app, staged, { origin: idpOrigin }), 403, 'forbidden')
    expect(await attachment(f)).toEqual(unattached)

    const confirmations = await Promise.all([complete(f.app, staged), complete(f.app, staged)])
    expect(confirmations.map((response) => response.status).sort()).toEqual([303, 400])
    const success = confirmations.find((response) => response.status === 303)
    if (!success) throw new Error('Expected one successful SAML confirmation')
    expect(success.headers.get('location')).toBe('/app/settings')
    expect(cookiesFrom(success).some((cookie) => cookie.startsWith(sessionCookie))).toBe(false)
    expect(await attachment(f)).toEqual({
      linked_user_id: f.people.member,
      linked_member_id: f.people.memberMember,
      completed_at: expect.any(Date),
    })
    expect(await links(f)).toEqual([
      {
        id: expect.any(String),
        subject: f.provider.subject,
        issuer: f.provider.issuer,
        user_id: f.people.member,
      },
    ])
    expect(await journal(f)).toMatchObject([
      { action: 'sso_link.linked', credential_id: f.actor.id },
      {
        action: 'scim_user.claimed',
        target_id: f.projection.id,
        credential_id: f.actor.id,
        details: {},
      },
    ])
    expect(await (await f.directory(`Users/${f.projection.id}`)).json()).toEqual(f.projection)
    expect(f.mailboxJobs).toEqual([])
    await expectError(await complete(f.app, staged), 400, 'sso_saml_completion_invalid')
  })

  it.each([false, true])(
    'keeps an ordinary SAML self-link separate from the matching claim with SCIM enabled=%s',
    async (scim) => {
      const f = await fixture({ oidc: true })
      const scenario = scim ? f : { ...f, ...instance({ scim, oidc: true }) }
      await expectError(
        await link(scenario, f.actor.cookies, { scimUserId: f.projection.id }),
        400,
        'invalid_request',
      )
      const ordinary = await linkAfterProof(scenario, { input: {} })
      const staged = await stage(
        scenario,
        await readAuthnRequest(ordinary.response, ordinary.cookies),
        'link',
      )
      const response = await complete(scenario.app, staged)
      expect(response.status).toBe(303)
      expect(await attachment(f)).toEqual(unattached)
      expect(await links(f)).toHaveLength(1)
      expect((await journal(f)).map(({ action }) => action)).toEqual(['sso_link.linked'])
    },
  )

  it('requires an explicit owner binding and fresh proof for SAML directory attachment', async () => {
    const f = await fixture()
    const { sso_binding_revision: revision } = await f.setBinding(null)
    const input = { providerId: f.provider.id, expectedRevision: revision }
    const path = bindingPath(f.people.team)
    const save = (cookies: string[], body: object = input, app = f.app) =>
      json(app, f.people.team, path, cookies, body, 'PUT')

    await expectError((await linkAfterProof(f)).response, 400, 'sso_oidc_completion_invalid')
    await expectError(await save(f.actor.cookies), 403, 'team_management_access_denied')
    await expectError(
      await save(f.manager.cookies, input, instance({ saml: false, oidc: true }).app),
      404,
      'sso_disabled',
    )
    expect(f.mailboxJobs).toEqual([])

    const proof = await prove(f, await save(f.manager.cookies), f.manager.cookies)
    const saved = await save(proof.cookies, { ...input, proofAttemptId: proof.attemptId })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ providerId: f.provider.id, revision: revision + 1 })
    const read = await f.app.request(new URL(path, publicUrl), {
      headers: { cookie: f.manager.cookies.join('; ') },
    })
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({
      providerId: f.provider.id,
      revision: revision + 1,
      claims: { providerAvailable: true, samlProviderSelection: true },
    })
    expect((await complete(f.app, await stage(f, await startClaim(f)))).status).toBe(303)
  })

  it('refuses start, ACS and confirmation while SAML is off and OIDC and SCIM are on', async () => {
    const f = await fixture()
    const staged = await stage(f, await startClaim(f))
    const outstanding = await startClaim(f)
    const assertion = await signedAssertion(outstanding, f.provider, f.email)
    const off = instance({ saml: false, oidc: true }).app

    await expectError(await link(f, f.actor.cookies, claimInput, off), 404, 'sso_disabled')
    await expectError(await acs(off, f.provider, assertion), 404, 'sso_disabled')
    await expectError(await complete(off, staged), 404, 'sso_disabled')
    expect(await attachment(f)).toEqual(unattached)
    expect(await links(f)).toEqual([])
    expect(await journal(f)).toEqual([])

    expect((await complete(f.app, staged)).status).toBe(303)
    expect(await attachment(f)).toMatchObject({ linked_user_id: f.people.member })
  })

  it('pauses only SAML directory claims when SCIM is off', async () => {
    const f = await fixture()
    const staged = await stage(f, await startClaim(f))
    const outstanding = await startClaim(f)
    const assertion = await signedAssertion(outstanding, f.provider, f.email)
    const off = instance({ scim: false }).app
    await expectError(
      await link(f, f.actor.cookies, claimInput, off),
      404,
      'scim_resources_disabled',
    )
    expectRefusedAcs(await acs(off, f.provider, assertion))
    await expectError(await complete(off, staged), 400, 'sso_saml_completion_invalid')
    expect(await attachment(f)).toEqual(unattached)
    expect(await links(f)).toEqual([])
    expect(await journal(f)).toEqual([])
    expect((await complete(f.app, staged)).status).toBe(303)
  })

  it('renews a SAML-bound claim with owner proof and refuses the old binding revision', async () => {
    const f = await fixture()
    const path = `/api/v1/organizations/${f.people.team}/provisioning/users/${f.projection.id}/renew-claim`
    await sql`UPDATE scim_user_claims
      SET created_at = clock_timestamp() - interval '49 hours',
        expires_at = clock_timestamp() - interval '1 hour'
      WHERE id = ${f.claim.id}::uuid`.execute(db)
    const { sso_binding_revision: revision } = await f.setBinding(f.provider.id)
    const input = {
      predecessorClaimId: f.claim.id,
      expectedAdmissionRevision: 1,
      expectedBindingRevision: revision,
    }
    const renew = (cookies: string[], body: object, app = f.app) =>
      json(app, f.people.team, path, cookies, body)
    await expectError(await renew(f.actor.cookies, input), 403, 'team_management_access_denied')
    await expectError(
      await renew(f.manager.cookies, input, instance({ saml: false, oidc: true }).app),
      404,
      'sso_disabled',
    )
    const stale = await prove(f, await renew(f.manager.cookies, input), f.manager.cookies)
    await f.setBinding(null)
    const { sso_binding_revision: newRevision } = await f.setBinding(f.provider.id)
    await expectError(
      await renew(stale.cookies, { ...input, proofAttemptId: stale.attemptId }),
      409,
      'scim_claim_renewal_unavailable',
    )
    const current = { ...input, expectedBindingRevision: newRevision }
    const fresh = await prove(f, await renew(f.manager.cookies, current), f.manager.cookies)
    expect(
      (await renew(fresh.cookies, { ...current, proofAttemptId: fresh.attemptId })).status,
    ).toBe(204)
    const generations = await db
      .selectFrom('scim_user_claims')
      .select(['id', 'purpose', 'completed_at', 'invalidated_at'])
      .where('scim_user_id', '=', f.projection.id)
      .orderBy('created_at')
      .execute()
    expect(generations).toEqual([
      {
        id: f.claim.id,
        purpose: 'sso_enrollment',
        completed_at: null,
        invalidated_at: expect.any(Date),
      },
      {
        id: expect.any(String),
        purpose: 'sso_enrollment',
        completed_at: null,
        invalidated_at: null,
      },
    ])
    expect(generations[1]?.id).not.toBe(f.claim.id)
    expect((await complete(f.app, await stage(f, await startClaim(f)))).status).toBe(303)
  })

  it.each(['saml', 'oidc'] as const)(
    'refuses the original SAML completion after rebinding to a different %s provider',
    async (protocol) => {
      const f = await fixture({ oidc: true })
      const staged = await stage(f, await startClaim(f))
      const other = await seedProvider(f.people.team, f.domainId, protocol)
      await f.setBinding(other.id)
      await expectError(await complete(f.app, staged), 400, 'sso_saml_completion_invalid')
      expect(await attachment(f)).toEqual(unattached)
      expect(await links(f)).toEqual([])

      await f.setBinding(f.provider.id)
      await expectError(await complete(f.app, staged), 400, 'sso_saml_completion_invalid')
      expect(await attachment(f)).toEqual(unattached)
      expect(await journal(f)).toEqual([])
      expect((await complete(f.app, await stage(f, await startClaim(f)))).status).toBe(303)
    },
  )

  it('checks the frozen binding at the cross-site ACS before staging consent', async () => {
    const f = await fixture()
    const attempt = await startClaim(f)
    const assertion = await signedAssertion(attempt, f.provider, f.email)
    await f.setBinding(null)
    await f.setBinding(f.provider.id)
    expectRefusedAcs(await acs(f.app, f.provider, assertion))
    expect(await attachment(f)).toEqual(unattached)
    expect(await links(f)).toEqual([])
    expect(await journal(f)).toEqual([])
  })

  it('checks the protocol of the bound provider when SAML alone is enabled', async () => {
    const f = await fixture()
    const oidc = await seedProvider(f.people.team, f.domainId, 'oidc')
    const { sso_binding_revision: revision } = await f.setBinding(oidc.id)
    const ownerRead = await f.app.request(new URL(bindingPath(f.people.team), publicUrl), {
      headers: { cookie: f.manager.cookies.join('; ') },
    })
    expect(ownerRead.status).toBe(200)
    expect(await ownerRead.json()).toMatchObject({
      providerId: oidc.id,
      revision,
      claims: { providerAvailable: false },
    })
    const renewal = await json(
      f.app,
      f.people.team,
      `/api/v1/organizations/${f.people.team}/provisioning/users/${f.projection.id}/renew-claim`,
      f.manager.cookies,
      {
        predecessorClaimId: f.claim.id,
        expectedAdmissionRevision: 1,
        expectedBindingRevision: revision,
      },
    )
    await expectError(renewal, 404, 'sso_disabled')
    const refused = await linkAfterProof(f)
    await expectError(refused.response, 400, 'sso_oidc_completion_invalid')
    expect(await attachment(f)).toEqual(unattached)
    expect(await journal(f)).toEqual([])
  })

  it('refuses a different verified subject for a frozen existing link and reuses only the exact link', async () => {
    const f = await fixture()
    const existing = await seedLink(f)
    const attempt = await startClaim(f)
    const different = { ...f.provider, subject: `other-synthetic-subject-${randomUUID()}` }
    const assertion = await signedAssertion(attempt, different, f.email)
    expectRefusedAcs(await acs(f.app, f.provider, assertion))
    expect(await attachment(f)).toEqual(unattached)
    expect(await links(f)).toMatchObject([{ id: existing.id, subject: f.provider.subject }])
    expect(await journal(f)).toEqual([])

    const staged = await stage(f, await startClaim(f))
    expect((await complete(f.app, staged)).status).toBe(303)
    expect(await attachment(f)).toMatchObject({ linked_user_id: f.people.member })
    expect(await links(f)).toMatchObject([{ id: existing.id, subject: f.provider.subject }])
    expect(await journal(f)).toMatchObject([{ action: 'scim_user.claimed' }])
  })

  it('rolls back the pending consumption, new link and attachment when the claim audit fails', async () => {
    const f = await fixture()
    const staged = await stage(f, await startClaim(f))
    // Refuse one synthetic team's final write without changing the deployed schema.
    await sql`ALTER TABLE audit_events ADD CONSTRAINT test_saml_claim_audit_failure
      CHECK (organization_id IS DISTINCT FROM ${sql.lit(f.people.team)}::uuid
        OR action <> 'scim_user.claimed') NOT VALID`.execute(db)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await complete(f.app, staged)).status).toBe(500)
      expect(await attachment(f)).toEqual(unattached)
      expect(await links(f)).toEqual([])
      expect(await journal(f)).toEqual([])
      const attempt = await db
        .selectFrom('sso_attempts')
        .select('consumed_at')
        .where('id', '=', staged.id)
        .executeTakeFirstOrThrow()
      expect(attempt.consumed_at).toBeNull()
    } finally {
      log.mockRestore()
      await sql`ALTER TABLE audit_events DROP CONSTRAINT test_saml_claim_audit_failure`.execute(db)
    }
    expect((await complete(f.app, staged)).status).toBe(303)
  })

  it('refuses directory attachment in a surviving SAML sign-in session without its browser proof', async () => {
    const f = await fixture()
    const other = await seedProvider(f.people.team, f.domainId)
    await seedLink(f, other)
    const attempt = await readAuthnRequest(
      await json(f.app, f.people.team, signInPath, [], { providerId: other.id, intent: 'sign_in' }),
    )
    const staged = pending(
      await acs(f.app, other, await signedAssertion(attempt, other, f.email)),
      attempt,
      null,
    )
    const signedIn = await complete(f.app, staged)
    expect(signedIn.status).toBe(303)
    const cookies = cookiesFrom(signedIn).filter((cookie) => cookie.startsWith(sessionCookie))
    expect(cookies).toHaveLength(1)
    const provenance = await db
      .selectFrom('auth.session')
      .select(['id', 'sign_in_source'])
      .where('userId', '=', f.people.member)
      .where('id', '!=', f.actor.id)
      .executeTakeFirstOrThrow()
    expect(provenance.sign_in_source).toBe('saml')
    const removed = await db
      .deleteFrom('sso_browser_proofs')
      .where('session_id', '=', provenance.id)
      .executeTakeFirst()
    expect(removed.numDeletedRows).toBe(1n)
    const refused = await linkAfterProof(f, { cookies })
    await expectError(refused.response, 400, 'sso_oidc_completion_invalid')
    expect(await attachment(f)).toEqual(unattached)
    expect(await links(f)).toEqual([])
    expect(await journal(f)).toEqual([])
  })
})
