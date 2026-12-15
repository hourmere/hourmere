import { randomUUID } from 'node:crypto'
import type { Principal } from '@hourmere/auth'
import { createDb } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  freshProofValues,
  type IdentityFixture,
  identityFixture,
  link,
  linkAttemptValues,
  proofValues,
  proveMailbox,
  seeded,
  session,
} from '../../../packages/db/src/sso-identity-fixtures.ts'
import {
  at,
  insert,
  oidcProviderValues,
  samlProviderValues,
} from '../../../packages/db/src/sso-storage-fixtures.ts'
import { createApp } from './app.ts'
import { bindingCookieName, sha256 } from './sso-mailbox-proof.ts'
import { LINK_SSO_ACCOUNT, OIDC_COMPLETE_LINK, OIDC_COMPLETE_SCIM_CLAIM } from './sso-oidc-link.ts'
import { configuredSsoCapabilities } from './sso-setting-fixtures.ts'
import type { SsoTeamReadDeps } from './sso-team-reads.ts'

const publicUrl = 'https://hourmere.example.test'
const settingOff = configuredSsoCapabilities('false', 'false')
const browser = 'a'.repeat(43)
const otherBrowser = 'b'.repeat(43)
const withoutSso = {
  kind: 'session',
  sessionId: 'f571ac9b-a4d9-40e8-9500-8d2071a68077',
  user: {
    id: '585d1355-b239-486c-bf76-e7867a1f43ca',
    name: 'Original User',
    email: 'original@example.test',
  },
  personalOrganizationId: 'af514911-7ccb-4db0-8f77-d310b1cb225d',
  organization: {
    id: 'b86334d0-238b-4a2a-8c48-af0dacd2f57b',
    name: 'Example Team',
    slug: 'example-team',
    personal: false,
  },
} satisfies Principal

function me(principal: Principal, ssoTeamReads: SsoTeamReadDeps, headers?: Record<string, string>) {
  const app = createApp({
    checkDb: async () => {},
    authHandler: async () => new Response(null, { status: 404 }),
    resolveCaller: async () => ({ ok: true, principal, setCookie: [] }),
    publicUrl,
    ssoTeamReads,
  })
  return app.request('/api/v1/me', headers ? { headers } : undefined)
}

describe.skipIf(!process.env.DATABASE_URL)('SSO /me projection', () => {
  let owned: TestDatabase
  let fixture: IdentityFixture
  let deps: SsoTeamReadDeps
  let principal: Extract<Principal, { kind: 'session' }>
  let fresh: Record<string, unknown>
  let authorization: Record<string, unknown>
  let completion: Record<string, unknown>
  let proof: Record<string, unknown>
  let samlProvider: Record<string, unknown>
  let secondSession: string
  const browserHeaders = (value = browser) => ({
    cookie: `${bindingCookieName(publicUrl)}=${value}`,
  })

  beforeAll(async () => {
    owned = await createTestDatabase(process.env.DATABASE_URL as string)
    deps = {
      db: createDb(owned.pool),
      capabilities: { ssoOidcEnabled: true, ssoSamlEnabled: false },
    }
    const client = await owned.pool.connect()
    try {
      await client.query('BEGIN')
      fixture = await identityFixture(client)
      const f = fixture
      const sessionId = f.sessions[f.member] as string
      secondSession = await session(client, f.member)
      await client.query('UPDATE auth.session SET "activeOrganizationId"=$1 WHERE id=ANY($2)', [
        f.team.toUpperCase(),
        [sessionId, secondSession, f.sessions[f.admin], f.sessions[f.otherOwner]],
      ])
      await insert(client, 'sso_policies', { organization_id: f.team, require_sso: true })
      samlProvider = await insert(client, 'sso_providers', {
        ...samlProviderValues(f.team),
        enabled: true,
      })
      principal = {
        ...withoutSso,
        sessionId,
        user: { ...withoutSso.user, id: f.member },
        organization: { ...withoutSso.organization, id: f.team },
      }

      const attempt = {
        ...linkAttemptValues(f),
        operation: LINK_SSO_ACCOUNT,
        browser_binding_digest: sha256(browser),
      }
      fresh = await insert(client, 'sso_attempts', {
        ...freshProofValues(f),
        operation: LINK_SSO_ACCOUNT,
        user_id: f.member,
        session_id: sessionId,
        browser_binding_digest: sha256(browser),
      })
      await proveMailbox(client, fresh)
      authorization = await insert(client, 'sso_attempts', attempt)
      completion = await insert(client, 'sso_attempts', {
        ...attempt,
        operation: OIDC_COMPLETE_LINK,
      })
      await insert(client, 'sso_attempts', { ...attempt, session_id: secondSession })
      await insert(client, 'sso_attempts', {
        ...attempt,
        user_id: f.admin,
        session_id: f.sessions[f.admin],
      })
      await insert(client, 'sso_attempts', {
        ...attempt,
        browser_binding_digest: sha256(otherBrowser),
      })
      await insert(client, 'sso_attempts', {
        ...attempt,
        organization_id: f.otherTeam,
        provider_id: f.otherProvider.id,
        provider_revision: f.otherProvider.revision,
      })
      const consumed = await insert(client, 'sso_attempts', attempt)
      await client.query('UPDATE sso_attempts SET consumed_at=clock_timestamp() WHERE id=$1', [
        consumed.id,
      ])
      await seeded(client, 'sso_attempts', { ...attempt, created_at: at(-60), expires_at: at(-30) })
      await link(f, f.admin)
      await link(f, f.member, f.otherProvider)
      const retiredProvider = await insert(client, 'sso_providers', {
        ...oidcProviderValues(f.team),
        enabled: true,
      })
      await link(f, f.member, retiredProvider)
      await client.query(
        'UPDATE sso_providers SET retired_at=clock_timestamp(), enabled=false WHERE id=$1',
        [retiredProvider.id],
      )
      proof = await insert(client, 'sso_browser_proofs', proofValues(f))
      await insert(client, 'sso_browser_proofs', {
        ...proofValues(f),
        session_id: secondSession,
        expires_at: at(120),
      })
      await client.query('COMMIT')
    } finally {
      client.release()
    }
  })

  afterAll(async () => {
    await owned?.drop()
  })

  it('pins the hard-off /me body byte-for-byte for a team without a policy', async () => {
    const response = await me(withoutSso, {
      db: deps.db,
      capabilities: { ssoOidcEnabled: false, ssoSamlEnabled: false },
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(
      '{"user":{"id":"585d1355-b239-486c-bf76-e7867a1f43ca","name":"Original User","email":"original@example.test"},' +
        '"personalOrganizationId":"af514911-7ccb-4db0-8f77-d310b1cb225d",' +
        '"organization":{"id":"b86334d0-238b-4a2a-8c48-af0dacd2f57b","name":"Example Team","slug":"example-team","personal":false},' +
        '"principal":{"kind":"session","apiKeyId":null}}',
    )
  })
  it('adds no summary while the OIDC setting is off for a team without stored SSO state', async () => {
    const hardOff = await me(withoutSso, {
      db: deps.db,
      capabilities: { ...settingOff, ssoOperatorSetting: false },
    })
    const response = await me(
      withoutSso,
      { db: deps.db, capabilities: settingOff },
      browserHeaders(),
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(await hardOff.text())
  })
  it('keeps the caller’s own link while the OIDC setting is off and offers nothing that adds trust', async () => {
    const response = await me(
      principal,
      { db: deps.db, capabilities: settingOff },
      browserHeaders(),
    )
    expect(response.status).toBe(200)
    const f = fixture
    expect(((await response.json()) as { sso: unknown }).sso).toEqual({
      requireSso: true,
      // No provider to sign in or link with, and no pending attempt to continue.
      providers: [],
      attempts: [],
      links: [
        { id: f.memberLink.id, providerId: f.provider.id, generation: f.memberLink.generation },
      ],
      // The proof is suspended, not revoked: it is not live while the setting is off.
      proofs: [],
    })
    expect(
      await deps.db
        .selectFrom('sso_browser_proofs')
        .select('id')
        .where('id', '=', proof.id as string)
        .execute(),
    ).toHaveLength(1)
  })
  it('returns only the active team’s safe provider metadata and the caller’s current status', async () => {
    const response = await me(principal, deps, browserHeaders())
    expect(response.status).toBe(200)
    const f = fixture
    const pending = (row: Record<string, unknown>, phase: string, providerId: unknown) => ({
      id: row.id,
      providerId,
      phase,
      mailboxProven: true,
      expiresAt: (row.expires_at as Date).toISOString(),
    })
    expect(await response.json()).toEqual({
      user: principal.user,
      personalOrganizationId: principal.personalOrganizationId,
      organization: principal.organization,
      principal: { kind: 'session', apiKeyId: null },
      sso: {
        requireSso: true,
        providers: [
          {
            id: f.provider.id,
            revision: f.provider.revision,
            displayName: f.provider.display_name,
          },
        ],
        attempts: [
          pending(fresh, 'fresh_proof', null),
          pending(authorization, 'authorization', f.provider.id),
          pending(completion, 'completion', f.provider.id),
        ].toSorted((a, b) => String(a.id).localeCompare(String(b.id))),
        links: [
          { id: f.memberLink.id, providerId: f.provider.id, generation: f.memberLink.generation },
        ],
        proofs: [
          {
            providerId: f.provider.id,
            expiresAt: (proof.expires_at as Date).toISOString(),
          },
        ],
      },
    })
  })

  it('identifies enabled SAML provider choices using only safe member fields', async () => {
    const response = await me(principal, {
      db: deps.db,
      capabilities: { ssoOidcEnabled: false, ssoSamlEnabled: true },
    })
    expect(response.status).toBe(200)
    const { sso } = (await response.json()) as { sso: { providers: unknown[] } }
    expect(sso.providers).toEqual([
      {
        id: samlProvider.id,
        revision: samlProvider.revision,
        displayName: samlProvider.display_name,
        protocol: 'saml',
      },
    ])
  })

  it('requires a current team session and its own browser for attempts', async () => {
    const noBinding = await me(principal, deps)
    expect(await noBinding.json()).toMatchObject({ sso: { attempts: [] } })
    const noMembership = await me(
      {
        ...principal,
        user: { ...principal.user, id: fixture.otherOwner },
        sessionId: fixture.sessions[fixture.otherOwner] as string,
      },
      deps,
      browserHeaders(),
    )
    expect(noMembership.status).toBe(200)
    expect(await noMembership.json()).not.toHaveProperty('sso')
    const personal = await me(
      { ...principal, organization: { ...principal.organization, personal: true } },
      deps,
      browserHeaders(),
    )
    expect(personal.status).toBe(200)
    expect(await personal.json()).not.toHaveProperty('sso')
  })

  it('limits the own-summary exception to browser sessions', async () => {
    const key = await me(
      { ...principal, kind: 'api_key', apiKeyId: randomUUID(), apiKeyScope: 'full' },
      deps,
      { ...browserHeaders(), authorization: 'Bearer hm_synthetic' },
    )
    expect(key.status).toBe(403)
    expect(await key.json()).toEqual({ error: 'sso_required' })
    const oauth = await me(
      {
        ...principal,
        kind: 'oauth',
        oauthConsentId: randomUUID(),
        clientId: 'synthetic',
        scopes: [],
      },
      deps,
      browserHeaders(),
    )
    expect(oauth.status).toBe(403)
    expect(await oauth.json()).toEqual({ error: 'sso_required' })
  })

  it('projects directory controls only with both capabilities, an eligible active team and the original browser', async () => {
    const f = fixture
    const client = await owned.pool.connect()
    let localSession: string
    let retiredOidcSession: string
    let claimAttempt: Record<string, unknown>
    let connection: Record<string, unknown>
    let boundProvider: Record<string, unknown>
    try {
      await client.query('BEGIN')
      boundProvider = await insert(client, 'sso_providers', {
        ...oidcProviderValues(f.team),
        enabled: true,
      })
      connection = await insert(client, 'scim_connections', {
        organization_id: f.team,
        sso_provider_id: boundProvider.id,
      })
      const createSession = async (source: 'mailbox' | 'oidc') =>
        (
          await client.query<{ id: string }>(
            `INSERT INTO auth.session ("expiresAt",token,"updatedAt","userId","activeOrganizationId",sign_in_source)
              VALUES (now() + interval '7 days',$1,now(),$2,$3,$4) RETURNING id`,
            [randomUUID(), f.member, f.team, source],
          )
        ).rows[0]?.id as string
      localSession = await createSession('mailbox')
      retiredOidcSession = await createSession('oidc')
      claimAttempt = await insert(client, 'sso_attempts', {
        ...linkAttemptValues(f),
        provider_id: boundProvider.id,
        provider_revision: boundProvider.revision,
        session_id: localSession,
        operation: OIDC_COMPLETE_SCIM_CLAIM,
        browser_binding_digest: sha256(browser),
      })
      await client.query('COMMIT')
    } finally {
      client.release()
    }
    const withClaims = {
      ...deps,
      capabilities: { ...deps.capabilities, scimResourcesEnabled: true },
    }
    const member = { ...principal, sessionId: localSession }
    const summary = async (viewer = member, context = withClaims, value = browser) => {
      const response = await me(viewer, context, browserHeaders(value))
      const { sso } = (await response.json()) as { sso?: unknown }
      return sso
    }

    // The member has a link to another provider and no SCIM User or claim rows.
    const eligible = await summary()
    expect(eligible).toMatchObject({
      scimClaimProviderId: boundProvider.id,
      attempts: [{ id: claimAttempt.id, phase: 'completion', scimEnrollment: true }],
    })
    expect(eligible).not.toHaveProperty('scimClaimManagement')
    expect(await summary({ ...member, sessionId: retiredOidcSession })).not.toHaveProperty(
      'scimClaimProviderId',
    )
    expect(await summary(member, withClaims, otherBrowser)).toMatchObject({ attempts: [] })
    for (const off of [
      { scimResourcesEnabled: false },
      { ssoOidcEnabled: false, ssoSamlEnabled: true },
    ]) {
      const disabled = await summary(member, {
        ...withClaims,
        capabilities: { ...withClaims.capabilities, ...off },
      })
      expect(disabled).toMatchObject({ attempts: [] })
      expect(disabled).not.toHaveProperty('scimClaimProviderId')
    }
    expect(await summary(principal)).not.toHaveProperty('scimClaimProviderId')
    const admin = {
      ...principal,
      user: { ...principal.user, id: f.admin },
      sessionId: f.sessions[f.admin] as string,
    }
    const managed = await summary(admin)
    expect(managed).toMatchObject({ scimClaimManagement: true })
    expect(managed).not.toMatchObject({
      attempts: expect.arrayContaining([expect.objectContaining({ scimEnrollment: true })]),
    })
    expect(managed).not.toHaveProperty('scimClaimProviderId')
    const otherTeam = { ...member, organization: { ...member.organization, id: f.otherTeam } }
    expect(await summary(otherTeam)).toBeUndefined()

    const entry = await deps.db
      .insertInto('scim_users')
      .values({
        organization_id: f.team,
        connection_id: connection.id as string,
        user_name: 'synthetic-directory-member',
        linked_user_id: f.member,
        linked_member_id: f.memberMember,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const attached = await summary()
    expect(attached).not.toHaveProperty('scimClaimProviderId')
    expect(attached).toMatchObject({ attempts: [] })

    // Retired directory rows do not prevent a new attachment.
    await deps.db
      .updateTable('scim_users')
      .set({ active: false, retired_at: new Date() })
      .where('id', '=', entry.id)
      .executeTakeFirstOrThrow()
    expect(await summary()).toMatchObject({ scimClaimProviderId: boundProvider.id })

    const linkClient = await owned.pool.connect()
    try {
      await link({ ...f, db: linkClient }, f.member, boundProvider)
    } finally {
      linkClient.release()
    }
    const linked = await summary()
    expect(linked).not.toHaveProperty('scimClaimProviderId')
    expect(linked).toMatchObject({ attempts: [] })
  })
})
