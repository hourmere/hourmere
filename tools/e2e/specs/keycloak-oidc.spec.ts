import type { Page } from '@playwright/test'
import { accountMenuButton, accountMenuPanel } from '../account-menu.ts'
import {
  acceptFixtureInvitation,
  button,
  clickPrivate,
  describeStrandedPage,
  emailLinkLabel,
  expectSession,
  expectSignedOut,
  genericOutcome,
  isAuthorization,
  mailboxPromptText,
  mailboxProofPath,
  mailboxSendLabel,
  noAccount,
  openMemberSettings,
  openPrivateLink,
  proveMailbox,
  returnPath,
  signInAtKeycloak,
  signInUrl,
  signInWithEmail,
  signOut,
  ssoLabel,
  startMemberLink,
  submitKeycloakLogin,
} from '../keycloak/browser.ts'
import {
  expect,
  type KeycloakFixture,
  MAILBOX_PROOF_CONSUME_PATH,
  MAILBOX_PROOF_SEND_PATH,
  test,
} from '../keycloak/fixture.ts'

const callbackRoute = '/api/auth/sso/callback/'
const completePath = '/api/auth/sso/oidc/complete'
const personalSignInLabels = ['Continue with Google', 'Sign in with Microsoft']

async function signInToCallback(page: Page, app: KeycloakFixture, username?: string) {
  const [callback] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.origin === app.url && url.pathname === `${callbackRoute}${app.providerId}`
    }),
    signInAtKeycloak(page, app, username),
  ])
  return callback
}

async function expectRefusal(page: Page, app: KeycloakFixture) {
  try {
    await expect(page.getByRole('alert')).toHaveText(
      'You could not be signed in. Please try again.',
    )
  } catch {
    throw new Error(`The sign-in refusal did not appear: ${await describeStrandedPage(page, app)}`)
  }
  const url = new URL(page.url())
  expect(url.origin === app.url && url.pathname === '/sign-in').toBe(true)
  await expectSignedOut(page, app)
}

test('linked Keycloak sign-in coexists with personal email, Google and Microsoft sign-in', {
  tag: '@cross-engine',
}, async ({ page, keycloak: app }) => {
  await page.goto(signInUrl(app))
  await expect(button(page, emailLinkLabel)).toBeVisible()
  for (const label of personalSignInLabels) await expect(button(page, label)).toBeVisible()

  await signInAtKeycloak(page, app)
  await expectSession(page, app, app.linkedUserId, false)
  expect(app.tokenExchanges()).toEqual(['issued'])
  await signOut(page, app)

  await page.goto(signInUrl(app))
  await expect(button(page, ssoLabel)).toBeVisible()
  await signInWithEmail(page, app, app.personal.email)
  await expectSession(page, app, app.personal.userId, true)

  for (const label of personalSignInLabels) {
    await signOut(page, app)
    await page.goto(signInUrl(app))
    await expect(button(page, ssoLabel)).toBeVisible()
    await clickPrivate(button(page, label))
    await expectSession(page, app, app.personal.userId, true)
  }
  expect(app.tokenExchanges()).toEqual(['issued'])
})

for (const field of ['state', 'nonce'] as const) {
  const testTamperedAuthorization = test.extend({ tamperedAuthorizationField: field })

  testTamperedAuthorization(
    `Keycloak sign-in refuses a tampered ${field}`,
    async ({ page, keycloak: app }) => {
      await page.goto(signInUrl(app))
      const callback = await signInToCallback(page, app)
      expect(callback.status()).toBe(302)
      expect(
        (await callback.headerValue('location')) === '/sign-in?error=unable_to_create_session',
      ).toBe(true)
      // State fails before the exchange. Nonce fails after a successful real exchange.
      expect(app.tokenExchanges()).toEqual(field === 'state' ? [] : ['issued'])
      await expectRefusal(page, app)
    },
  )
}

test('Keycloak sign-in refuses a used authorization code with consumed or fresh state', async ({
  page,
  keycloak: app,
}) => {
  await page.goto(signInUrl(app))
  const [incoming] = await Promise.all([
    page.waitForRequest((request) => {
      const url = new URL(request.url())
      return url.origin === app.url && url.pathname === `${callbackRoute}${app.providerId}`
    }),
    signInAtKeycloak(page, app),
  ])
  const original = new URL(incoming.url())
  if (!original.searchParams.get('code') || !original.searchParams.get('state'))
    throw new Error('Keycloak did not return an authorization code and state')
  await expectSession(page, app, app.linkedUserId, false)
  await signOut(page, app)

  await openPrivateLink(page, original)
  await expectRefusal(page, app)
  expect(app.tokenExchanges()).toEqual(['issued'])

  // Start a fresh browser-bound attempt, then return the used code with its new state.
  // The callback reaches the actual Keycloak token endpoint with its new PKCE verifier.
  await page.route(
    (url) => isAuthorization(url, app),
    async (route) => {
      const state = new URL(route.request().url()).searchParams.get('state')
      if (!state || state === original.searchParams.get('state'))
        throw new Error('The second sign-in did not start a fresh OIDC attempt')
      const replay = new URL(original)
      replay.searchParams.set('state', state)
      await route.fulfill({
        status: 302,
        headers: { location: replay.href, 'Cache-Control': 'no-store' },
      })
    },
    { times: 1 },
  )
  await page.goto(signInUrl(app))
  await clickPrivate(button(page, ssoLabel))
  await expectRefusal(page, app)
  expect(app.tokenExchanges()).toEqual(['issued', 'invalid_code'])
})

async function beginAdmission(page: Page, app: KeycloakFixture, username: string) {
  await page.goto(signInUrl(app))
  const callback = await signInToCallback(page, app, username)
  expect(callback.status()).toBe(302)
  const location = await callback.headerValue('location')
  const target = location && URL.canParse(location, app.url) ? new URL(location, app.url) : null
  expect(
    target !== null &&
      target.origin === app.url &&
      target.pathname === mailboxProofPath &&
      target.search === '' &&
      /^#attempt=[a-f0-9-]{36}$/.test(target.hash),
  ).toBe(true)
  await expect(page.getByRole('heading', { name: 'Verify your email', exact: true })).toBeVisible()
  await expect(button(page, mailboxSendLabel)).toBeEnabled()
  await expectSignedOut(page, app)
}

async function submitAdmission(page: Page, app: KeycloakFixture) {
  const [completion] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url() === `${app.url}${completePath}`,
    ),
    button(page, 'Continue').click(),
  ])
  return completion
}

async function continueAdmission(page: Page, app: KeycloakFixture, status: number) {
  const completion = await submitAdmission(page, app)
  expect(completion.status()).toBe(status)
  await expect(page.getByText(genericOutcome, { exact: true })).toBeVisible()
  await expectSignedOut(page, app)
  return completion
}

test('a team member proves their Hourmere mailbox and explicitly links Keycloak', async ({
  page,
  context,
  keycloak: app,
}) => {
  const { email, subject, username } = app.idp.linkable
  await openMemberSettings(page, app)
  const before = await app.account(email)
  expect(before).toMatchObject({
    userId: app.linkableUserId,
    teamRole: 'member',
    linkedSubjects: [],
    sessionCount: 1,
    personalSpace: true,
  })

  await startMemberLink(page, app, email)
  expect(app.tokenExchanges()).toEqual([])
  await submitKeycloakLogin(page, app, username)
  await expect(page.getByRole('heading', { name: 'Confirm your SSO link' })).toBeVisible()
  expect(await app.account(email)).toEqual(before)
  await button(page, 'Confirm link').click()
  await expect(page.getByText('Sign-in method linked.', { exact: true })).toBeVisible()
  expect(await app.account(email)).toEqual({ ...before, linkedSubjects: [subject] })
  expect(app.tokenExchanges()).toEqual(['issued'])

  // Finishing the linking callback returns focus to the settings heading.
  await expect(page.getByRole('heading', { name: 'Your team sign-in', exact: true })).toBeFocused()
  await signOut(page, app)
  await context.clearCookies()
  await page.goto(signInUrl(app))
  await signInAtKeycloak(page, app, username)
  await expectSession(page, app, app.linkableUserId, false)
  expect(app.tokenExchanges()).toEqual(['issued', 'issued'])
})

async function browserPost(
  page: Page,
  path: string,
  organizationId: string,
  body: Record<string, string>,
) {
  try {
    return await page.evaluate(
      async ({ path, organizationId, body }) => {
        const response = await fetch(path, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Expected-Organization-Id': organizationId,
          },
          body: JSON.stringify(body),
        })
        return {
          status: response.status,
          redirected: response.redirected,
          pathname: new URL(response.url).pathname,
          value: response.headers.get('content-type')?.includes('application/json')
            ? await response.json()
            : undefined,
        }
      },
      { path, organizationId, body },
    )
  } catch {
    throw new Error('The browser could not submit the fixture enrollment step')
  }
}

test.describe('with the fixture-only SCIM claim flow enabled', () => {
  test.use({ explicitScimClaims: true })

  test('a proved member confirms a SCIM attachment after the real Keycloak callback', async ({
    page,
    keycloak: app,
  }) => {
    const { email, subject, username } = app.idp.linkable
    const scimUserId = await app.provisionLinkableUser()
    const state = () =>
      app.db
        .selectFrom('scim_users as u')
        .innerJoin('scim_user_claims as c', 'c.scim_user_id', 'u.id')
        .select([
          'u.linked_user_id',
          'u.linked_member_id',
          'c.purpose',
          'c.invitation_id',
          'c.completed_at',
        ])
        .where('u.id', '=', scimUserId)
        .executeTakeFirstOrThrow()
    const pending = await state()
    expect(pending).toEqual({
      linked_user_id: null,
      linked_member_id: null,
      purpose: 'sso_enrollment',
      invitation_id: null,
      completed_at: null,
    })
    const member = await app.db
      .selectFrom('auth.member')
      .select('id')
      .where('userId', '=', app.linkableUserId)
      .where('organizationId', '=', app.teamId)
      .executeTakeFirstOrThrow()

    await openMemberSettings(page, app)
    const before = await app.account(email)
    const path = `/api/v1/team/sso/providers/${app.providerId}/link`
    const intent = { claimIntent: 'scim_enrollment' }
    const challenge = await browserPost(page, path, app.teamId, intent)
    expect(challenge.status).toBe(403)
    expect(challenge.value).toMatchObject({
      error: 'sso_reauthentication_required',
      proofMethods: ['mailbox'],
    })
    const attemptId = challenge.value?.attemptId
    if (typeof attemptId !== 'string') throw new Error('Missing fixture mailbox attempt')
    expect(
      (await browserPost(page, MAILBOX_PROOF_SEND_PATH, app.teamId, { attemptId })).status,
    ).toBe(202)
    const proofLink = await app.mailboxLink(email)
    const token = new URLSearchParams(proofLink.hash.slice(1)).get('token')
    if (!token) throw new Error('Missing fixture mailbox token')
    expect(
      (await browserPost(page, MAILBOX_PROOF_CONSUME_PATH, app.teamId, { attemptId, token }))
        .status,
    ).toBe(200)

    const authorized = await browserPost(page, path, app.teamId, {
      ...intent,
      proofAttemptId: attemptId,
    })
    expect(authorized.status).toBe(200)
    const authorization =
      typeof authorized.value?.url === 'string' ? URL.parse(authorized.value.url) : null
    if (!authorization || !isAuthorization(authorization, app))
      throw new Error('The fixture did not return a Keycloak authorization URL')
    await openPrivateLink(page, authorization)
    const [callback] = await Promise.all([
      page.waitForResponse((response) =>
        response.url().startsWith(`${app.url}${callbackRoute}${app.providerId}?`),
      ),
      submitKeycloakLogin(page, app, username),
    ])
    expect(callback.status()).toBe(302)
    expect(app.tokenExchanges()).toEqual(['issued'])
    const location = await callback.headerValue('location')
    const staged = location ? URL.parse(location, app.url) : null
    if (staged?.origin !== app.url || staged.pathname !== '/app/settings')
      throw new Error('The Keycloak callback did not stage a fixture link')
    const completionId = new URLSearchParams(staged.hash.slice(1)).get('sso-link')
    if (!completionId) throw new Error('Missing fixture completion attempt')
    await expect
      .poll(() => {
        const url = new URL(page.url())
        return url.origin === app.url && url.pathname === '/app/settings'
      })
      .toBe(true)
    expect(await state()).toEqual(pending)
    expect(await app.account(email)).toEqual(before)

    // The fixture calls the completion API directly until the enrollment UI ships.
    const complete = await browserPost(page, completePath, app.teamId, { attemptId: completionId })
    expect(complete).toMatchObject({ status: 200, redirected: true, pathname: '/app/settings' })
    expect(await state()).toEqual({
      ...pending,
      linked_user_id: app.linkableUserId,
      linked_member_id: member.id,
      completed_at: expect.any(Date),
    })
    expect(await app.account(email)).toEqual({ ...before, linkedSubjects: [subject] })
    expect(
      await app.db
        .selectFrom('audit_events')
        .select(['actor_id', 'credential_type', 'details'])
        .where('organization_id', '=', app.teamId)
        .where('target_id', '=', scimUserId)
        .where('action', '=', 'scim_user.claimed')
        .execute(),
    ).toEqual([{ actor_id: app.linkableUserId, credential_type: 'session', details: {} }])
  })
})

test('unlinked subjects get the same prompt and a matching verified IdP email grants no account', async ({
  page,
  context,
  keycloak: app,
}) => {
  const { sameEmail, unverified } = app.idp
  const owner = await app.account(sameEmail.email)
  expect(owner).toMatchObject({
    userId: app.linkedUserId,
    linkedSubjects: [app.idp.linked.subject],
    sessionCount: 0,
  })
  await beginAdmission(page, app, sameEmail.username)
  const mailboxPrompt = await mailboxPromptText(page)
  expect(mailboxPrompt.includes(sameEmail.email), 'The prompt must omit the mailbox').toBe(false)
  await expect(button(page, 'Continue')).toHaveCount(0)
  expect(await app.account(sameEmail.email)).toEqual(owner)

  // Even the mailbox holder must sign in independently and explicitly link an existing account.
  await proveMailbox(page, app, sameEmail.email)
  const existing = await continueAdmission(page, app, 200)
  expect((await existing.json()).status === 'link_required').toBe(true)
  expect(await app.account(sameEmail.email)).toEqual(owner)

  await context.clearCookies()
  await beginAdmission(page, app, unverified.username)
  expect((await mailboxPromptText(page)) === mailboxPrompt, 'The mailbox prompts must match').toBe(
    true,
  )
  expect(await app.account(unverified.email)).toEqual(noAccount)
  expect(app.tokenExchanges()).toEqual(['issued', 'issued'])
})

test('a proved Keycloak recipient explicitly accepts a pending invitation on closed signup', async ({
  page,
  keycloak: app,
}) => {
  const { email, subject, username } = app.idp.invited
  await beginAdmission(page, app, username)
  expect(await app.account(email)).toEqual(noAccount)
  const attemptId = await proveMailbox(page, app, email)
  const waiting = await continueAdmission(page, app, 409)
  expect((await waiting.json()).error === 'sso_invitation_required').toBe(true)
  expect(await app.invitationStatus()).toBe('pending')
  expect(await app.account(email)).toEqual(noAccount)

  expect(await acceptFixtureInvitation(page, app, attemptId)).toBe(200)
  expect(await app.invitationStatus()).toBe('accepted')
  const admitted = await app.account(email)
  expect(admitted).toMatchObject({
    teamRole: 'member',
    linkedSubjects: [subject],
    sessionCount: 1,
    personalSpace: true,
  })
  if (!admitted.userId) throw new Error('Invitation acceptance did not create a fixture account')
  await page.goto(`${app.url}${returnPath}`)
  await expectSession(page, app, admitted.userId, false)
  expect(app.tokenExchanges()).toEqual(['issued'])
})

test.describe('JIT team admission', () => {
  test.use({ admission: 'jit' })

  test.describe('open signup', () => {
    test.use({ signupMode: 'open' })

    test('a new Keycloak subject joins as a member after Hourmere mailbox proof', async ({
      page,
      keycloak: app,
    }) => {
      const { email, subject, username } = app.idp.unverified
      await beginAdmission(page, app, username)
      expect(await app.account(email)).toEqual(noAccount)
      await proveMailbox(page, app, email)
      expect(await app.account(email)).toEqual(noAccount)
      const completion = await submitAdmission(page, app)
      expect(completion.status()).toBe(302)
      expect((await completion.headerValue('location')) === returnPath).toBe(true)
      // The completion response follows the admission transaction. Read its committed state
      // before waiting for the separate browser navigation to the signed-in shell.
      const admitted = await app.account(email)
      expect(admitted).toMatchObject({
        teamRole: 'member',
        linkedSubjects: [subject],
        sessionCount: 1,
        personalSpace: true,
      })
      if (!admitted.userId) throw new Error('JIT admission did not create a fixture account')
      await expectSession(page, app, admitted.userId, false)
      await accountMenuButton(page).click()
      await expect(accountMenuPanel(page).getByRole('button', { name: 'Sign out' })).toBeVisible()
      expect(app.tokenExchanges()).toEqual(['issued'])
    })
  })

  test('closed signup refuses a proved Keycloak mailbox without a current invitation', async ({
    page,
    keycloak: app,
  }) => {
    const { email, username } = app.idp.unverified
    await beginAdmission(page, app, username)
    await proveMailbox(page, app, email)
    const refused = await continueAdmission(page, app, 403)
    expect((await refused.json()).error === 'signup_disabled').toBe(true)
    expect(await app.account(email)).toEqual(noAccount)
    expect(app.tokenExchanges()).toEqual(['issued'])
  })
})

test.describe('with the OIDC setting off', () => {
  test.use({ oidcEnabled: false, samlEnabled: false })

  test('the same seeded fixture offers no SSO sign-in, link, or admission entry', async ({
    page,
    keycloak: app,
  }) => {
    await page.goto(signInUrl(app))
    await expect(button(page, emailLinkLabel)).toBeVisible()
    for (const label of personalSignInLabels) await expect(button(page, label)).toBeVisible()
    await expect(button(page, ssoLabel)).toHaveCount(0)
    const start = await page.request.post(`${app.url}/api/auth/sign-in/sso`, {
      headers: { origin: app.url },
      data: { providerId: app.providerId, intent: 'sign_in', returnTo: returnPath },
    })
    expect(start.status()).toBe(404)
    expect((await start.json()).error === 'sso_disabled').toBe(true)

    await page.goto(`${app.url}${mailboxProofPath}#attempt=${app.providerId}`)
    await expect(
      page.getByText('Identity verification is unavailable.', { exact: true }),
    ).toBeVisible()
    await expect(button(page, mailboxSendLabel)).toHaveCount(0)
    await expect(button(page, 'Continue')).toHaveCount(0)

    const capabilities = await openMemberSettings(page, app)
    expect(capabilities).toMatchObject({ ssoOidcEnabled: false, ssoSamlEnabled: false })
    await expect(page.getByRole('heading', { name: 'Your team sign-in' })).toHaveCount(0)
    await expect(button(page, 'Link account (Fixture Keycloak)')).toHaveCount(0)
    const link = await page.request.post(
      `${app.url}/api/v1/team/sso/providers/${app.providerId}/link`,
      {
        headers: { origin: app.url, 'X-Expected-Organization-Id': app.teamId },
        data: {},
      },
    )
    expect(link.status()).toBe(404)
    expect((await link.json()).error === 'sso_disabled').toBe(true)
    const complete = await page.request.post(`${app.url}${completePath}`, {
      headers: { origin: app.url },
      data: { attemptId: app.providerId },
    })
    expect(complete.status()).toBe(404)
    expect((await complete.json()).error === 'sso_disabled').toBe(true)
    expect(app.tokenExchanges()).toEqual([])
  })
})
