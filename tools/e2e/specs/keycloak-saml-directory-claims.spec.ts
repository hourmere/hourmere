import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { sql } from 'kysely'
import {
  SAML_COMPLETE_PATH,
  samlServiceProviderUrls,
} from '../../../apps/server/src/sso-saml-state.ts'
import {
  button,
  clickPrivate,
  completeSamlCeremony,
  expectSession,
  openMemberSettings,
  proveMailbox,
  readFixtureApi,
  samlClient,
  samlSignInUrl,
  signInAtKeycloak,
  signInWithEmail,
  signOut,
  startMemberLink,
  submitKeycloakLogin,
  switchToFixtureTeam,
} from '../keycloak/browser.ts'
import { expect, type KeycloakFixture, OIDC_COMPLETE_PATH, test } from '../keycloak/fixture.ts'

const attach = 'Attach directory account'
const confirm = 'Confirm directory attachment'
const claimIntent = 'scim_enrollment'
const releaseOn = { scimProvisioningEnabled: true }
const samlCompletionInvalid = { status: 400, error: 'sso_saml_completion_invalid' }
const rollbackSettings = [
  {
    settings: { scimProvisioningEnabled: false, samlEnabled: true },
    startError: 'scim_resources_disabled',
    completion: samlCompletionInvalid,
  },
  {
    settings: { scimProvisioningEnabled: true, samlEnabled: false },
    startError: 'sso_disabled',
    completion: { status: 404, error: 'sso_disabled' },
  },
] as const

test.use({
  protocol: 'saml',
  scimProvisioningEnabled: true,
  scimSamlClaimEnabled: true,
  allowFixtureSignupDomain: true,
})

async function postFixtureApi(
  request: APIRequestContext,
  url: string,
  options: Parameters<APIRequestContext['post']>[1],
) {
  try {
    return await request.post(url, options)
  } catch {
    throw new Error('The browser could not submit the fixture API request')
  }
}

async function postClaimCompletion(
  request: APIRequestContext,
  app: KeycloakFixture,
  attemptId: string,
  intent = claimIntent,
) {
  const response = await postFixtureApi(request, `${app.url}${SAML_COMPLETE_PATH}`, {
    headers: { Origin: app.url },
    form: { attemptId, intent },
    maxRedirects: 0,
  })
  return { status: response.status(), error: (await response.json().catch(() => null))?.error }
}

async function claimState(app: KeycloakFixture, scimUserId: string) {
  return app.db
    .selectFrom('scim_users as u')
    .innerJoin('scim_user_claims as c', 'c.scim_user_id', 'u.id')
    .select(['c.id', 'c.purpose', 'c.invitation_id', 'c.completed_at', 'c.expires_at'])
    .select(['u.linked_user_id', 'u.linked_member_id', 'u.admission_revision'])
    .where('u.id', '=', scimUserId)
    .orderBy('c.created_at', 'desc')
    .orderBy('c.id', 'desc')
    .executeTakeFirstOrThrow()
}

async function binding(app: KeycloakFixture) {
  return app.db
    .selectFrom('scim_connections')
    .select(['sso_provider_id', 'sso_binding_revision'])
    .where('organization_id', '=', app.teamId)
    .executeTakeFirstOrThrow()
}

async function openOwnerSettings(page: Page, app: KeycloakFixture) {
  await page.goto(`${app.url}/sign-in`)
  await signInWithEmail(page, app, app.idp.linked.email)
  await expectSession(page, app, app.linkedUserId, true)
  await switchToFixtureTeam(page, app)
  await page.goto(`${app.url}/app/settings`)
}

async function setBinding(page: Page, app: KeycloakFixture, providerId: string) {
  const panel = page.getByRole('region', { name: 'Directory claims', exact: true })
  await panel
    .getByRole('combobox', { name: 'SSO connection', exact: true })
    .selectOption(providerId)
  await panel.getByRole('button', { name: 'Save binding', exact: true }).click()
  await finishOwnerProof(page, app)
  await expect(panel.getByText('Directory binding saved.', { exact: true })).toBeVisible()
}

async function finishOwnerProof(page: Page, app: KeycloakFixture) {
  const panel = page.getByRole('region', { name: 'Directory claims', exact: true })
  await proveMailbox(page, app, app.idp.linked.email)
  await panel.getByRole('button', { name: 'Continue', exact: true }).click()
}

async function stageClaim(page: Page, app: KeycloakFixture, scimUserId: string) {
  const { email, username } = app.idp.linkable
  const panel = page.getByRole('region', { name: 'Your team sign-in', exact: true })
  await button(page, attach).click()
  await expect(panel.getByText(/suspend or remove your access to this team/i)).toBeVisible()
  await panel.getByRole('textbox', { name: 'Directory User ID (optional)' }).fill(scimUserId)
  await button(page, 'Verify and continue').click()
  await proveMailbox(page, app, email)
  await button(page, 'Continue').click()
  await clickPrivate(
    panel.getByRole('link', { name: 'Continue to identity provider', exact: true }),
  )

  const { acsUrl } = samlServiceProviderUrls(app.url, app.providerId)
  const [acs] = await Promise.all([
    page.waitForResponse((response) => response.url() === acsUrl),
    submitKeycloakLogin(page, app, username),
  ])
  expect(acs.status()).toBe(303)
  const location = await acs.headerValue('location')
  const consent = location ? URL.parse(location, app.url) : null
  const attemptId = consent?.searchParams.get('attemptId')
  if (
    !consent ||
    consent.origin !== app.url ||
    consent.pathname !== SAML_COMPLETE_PATH ||
    consent.searchParams.get('intent') !== claimIntent ||
    !attemptId
  )
    throw new Error('The SAML ACS did not stage same-origin directory consent')

  await expect(button(page, confirm)).toBeVisible()
  const fields = new URLSearchParams(acs.request().postData() ?? '')
  expect(fields.has('SAMLResponse') && fields.has('RelayState')).toBe(true)
  return { attemptId, fields }
}

async function isolatedHourmereBrowser(browser: Browser, app: KeycloakFixture) {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === app.url ? route.continue() : route.abort(),
  )
  return context
}

test('a separately signed-in member attaches their existing account through a signed SAML assertion', async ({
  browser,
  page,
  keycloak: app,
}) => {
  test.setTimeout(90_000)
  await samlClient(app).setSignAssertions(true)
  const entry = await app.provisionLinkableUser({ bindProvider: false })
  const initialBinding = await binding(app)
  expect(initialBinding.sso_provider_id).toBeNull()
  const initialClaim = await claimState(app, entry.id)
  expect(initialClaim).toMatchObject({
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
  const { email, subject } = app.idp.linkable

  await openOwnerSettings(page, app)
  await setBinding(page, app, app.providerId)
  expect(await binding(app)).toEqual({
    sso_provider_id: app.providerId,
    sso_binding_revision: initialBinding.sso_binding_revision + 1,
  })
  await signOut(page, app)

  await openMemberSettings(page, app)
  const before = await app.account(email)
  expect(before).toMatchObject({
    userId: app.linkableUserId,
    teamRole: 'member',
    linkedSubjects: [],
    sessionCount: 1,
    personalSpace: true,
  })
  const { attemptId, fields } = await stageClaim(page, app, entry.id)
  expect(await claimState(app, entry.id)).toEqual(initialClaim)
  expect(await app.account(email)).toEqual(before)
  expect(await postClaimCompletion(page.request, app, attemptId, 'link')).toEqual(
    samlCompletionInvalid,
  )
  const crossProtocol = await postFixtureApi(page.request, `${app.url}${OIDC_COMPLETE_PATH}`, {
    headers: { Origin: app.url },
    data: { attemptId },
    maxRedirects: 0,
  })
  expect(crossProtocol.status()).toBe(400)
  expect(await crossProtocol.json()).toMatchObject({ error: 'sso_oidc_completion_invalid' })

  const foreignBrowser = await isolatedHourmereBrowser(browser, app)
  try {
    const foreignPage = await foreignBrowser.newPage()
    await openMemberSettings(foreignPage, app)
    expect(await postClaimCompletion(foreignBrowser.request, app, attemptId)).toEqual(
      samlCompletionInvalid,
    )
    await signOut(foreignPage, app)
  } finally {
    await foreignBrowser.close()
  }
  const replay = await app.postSamlToPeer(fields)
  expect(replay.status).toBe(303)
  expect(replay.location === '/sign-in?error=unable_to_create_session').toBe(true)
  expect(
    await app.db
      .selectFrom('audit_events')
      .select('details')
      .where('target_id', '=', app.providerId)
      .where('action', '=', 'sso_authentication.replay_rejected')
      .execute(),
  ).toEqual([{ details: expect.objectContaining({ method: 'saml' }) }])
  expect(await claimState(app, entry.id)).toEqual(initialClaim)
  expect(await app.account(email)).toEqual(before)

  for (const { settings, startError, completion } of rollbackSettings) {
    await app.reloadRollout(settings)
    const instance = await readFixtureApi(page, `${app.url}/api/v1/instance`)
    expect(await instance.json()).toMatchObject({
      scimProvisioningEnabled: settings.scimProvisioningEnabled,
      ssoOidcEnabled: true,
      ssoSamlEnabled: settings.samlEnabled,
    })
    const start = await postFixtureApi(
      page.request,
      `${app.url}/api/v1/team/sso/providers/${app.providerId}/link`,
      {
        headers: { Origin: app.url, 'X-Expected-Organization-Id': app.teamId },
        data: { claimIntent, scimUserId: entry.id },
      },
    )
    expect(start.status()).toBe(404)
    expect(await start.json()).toMatchObject({ error: startError })
    expect(await postClaimCompletion(page.request, app, attemptId)).toEqual(completion)
    const read = await entry.read()
    if (settings.scimProvisioningEnabled) {
      expect(read).toEqual({ status: 200, body: entry.created })
    } else {
      expect(read.status).toBe(404)
    }
    expect(await claimState(app, entry.id)).toEqual(initialClaim)
    expect(await app.account(email)).toEqual(before)
  }

  await app.reloadRollout(releaseOn)
  expect((await completeSamlCeremony(page, app, confirm)).status()).toBe(303)
  await expect(button(page, 'Unlink account (Fixture Keycloak)')).toBeVisible()
  expect(await app.account(email)).toEqual({ ...before, linkedSubjects: [subject] })
  const attached = await claimState(app, entry.id)
  expect(attached).toEqual({
    ...initialClaim,
    linked_user_id: app.linkableUserId,
    linked_member_id: member.id,
    completed_at: expect.any(Date),
  })
  expect(await entry.read()).toEqual({ status: 200, body: entry.created })
  expect(await postClaimCompletion(page.request, app, attemptId)).toEqual(samlCompletionInvalid)
  expect(
    await app.db
      .selectFrom('audit_events')
      .select(['actor_id', 'credential_type', 'details'])
      .where('organization_id', '=', app.teamId)
      .where('target_id', '=', entry.id)
      .where('action', '=', 'scim_user.claimed')
      .execute(),
  ).toEqual([{ actor_id: app.linkableUserId, credential_type: 'session', details: {} }])

  for (const { settings } of rollbackSettings) {
    await app.reloadRollout(settings)
    expect(await claimState(app, entry.id)).toEqual(attached)
    expect(await app.account(email)).toEqual({ ...before, linkedSubjects: [subject] })
  }
})

test('clearing and restoring the SAML binding refuses an already staged attachment', async ({
  browser,
  page,
  keycloak: app,
}) => {
  test.setTimeout(90_000)
  await samlClient(app).setSignAssertions(true)
  const entry = await app.provisionLinkableUser()
  const initialBinding = await binding(app)
  const initialClaim = await claimState(app, entry.id)
  await openMemberSettings(page, app)
  const { email } = app.idp.linkable
  const account = await app.account(email)
  const { attemptId } = await stageClaim(page, app, entry.id)

  const ownerBrowser = await isolatedHourmereBrowser(browser, app)
  try {
    const ownerPage = await ownerBrowser.newPage()
    await openOwnerSettings(ownerPage, app)
    await setBinding(ownerPage, app, '')
    expect(await binding(app)).toEqual({
      sso_provider_id: null,
      sso_binding_revision: initialBinding.sso_binding_revision + 1,
    })
    expect(await postClaimCompletion(page.request, app, attemptId)).toEqual(samlCompletionInvalid)
    expect(await claimState(app, entry.id)).toEqual(initialClaim)

    await setBinding(ownerPage, app, app.providerId)
    expect(await binding(app)).toEqual({
      sso_provider_id: app.providerId,
      sso_binding_revision: initialBinding.sso_binding_revision + 2,
    })
    expect(await postClaimCompletion(page.request, app, attemptId)).toEqual(samlCompletionInvalid)
    expect(await claimState(app, entry.id)).toEqual(initialClaim)
    expect(await app.account(email)).toEqual(account)

    await app.db
      .updateTable('scim_user_claims')
      .set({
        created_at: sql<Date>`clock_timestamp() - interval '49 hours'`,
        expires_at: sql<Date>`clock_timestamp() - interval '1 hour'`,
      })
      .where('id', '=', initialClaim.id)
      .executeTakeFirstOrThrow()
    const expired = await claimState(app, entry.id)
    for (const { settings, startError } of rollbackSettings) {
      await app.reloadRollout(settings)
      const renew = await postFixtureApi(
        ownerPage.request,
        `${app.url}/api/v1/organizations/${app.teamId}/provisioning/users/${entry.id}/renew-claim`,
        {
          headers: { Origin: app.url, 'X-Expected-Organization-Id': app.teamId },
          data: {
            predecessorClaimId: initialClaim.id,
            expectedAdmissionRevision: initialClaim.admission_revision,
            expectedBindingRevision: initialBinding.sso_binding_revision + 2,
          },
        },
      )
      expect(renew.status()).toBe(404)
      expect(await renew.json()).toMatchObject({ error: startError })
      expect(await claimState(app, entry.id)).toEqual(expired)
    }
    await app.reloadRollout(releaseOn)
    await ownerPage.reload()
    await button(ownerPage, `Renew claim for ${entry.id}`).click()
    await finishOwnerProof(ownerPage, app)
    await expect(ownerPage.getByText('Directory claim renewed.', { exact: true })).toBeVisible()
    const renewed = await claimState(app, entry.id)
    expect(renewed.id).not.toBe(initialClaim.id)
    expect(renewed).toMatchObject({ linked_member_id: null, completed_at: null })
    expect(await postClaimCompletion(page.request, app, attemptId)).toEqual(samlCompletionInvalid)
  } finally {
    await ownerBrowser.close()
  }
})

test('ordinary SAML linking leaves the matching directory claim pending', async ({
  page,
  context,
  keycloak: app,
}) => {
  await samlClient(app).setSignAssertions(true)
  const entry = await app.provisionLinkableUser()
  const before = await claimState(app, entry.id)
  const { email, subject, username } = app.idp.linkable
  await openMemberSettings(page, app)
  const account = await app.account(email)

  await startMemberLink(page, app, email)
  await submitKeycloakLogin(page, app, username)
  expect((await completeSamlCeremony(page, app, 'Link account')).status()).toBe(303)
  expect(await app.account(email)).toEqual({ ...account, linkedSubjects: [subject] })
  expect(await claimState(app, entry.id)).toEqual(before)

  await app.reloadRollout({ scimProvisioningEnabled: false })
  await signOut(page, app)
  await context.clearCookies()
  await page.goto(samlSignInUrl(app))
  await signInAtKeycloak(page, app, username)
  expect((await completeSamlCeremony(page, app)).status()).toBe(303)
  await expectSession(page, app, app.linkableUserId, false)
  expect(await claimState(app, entry.id)).toEqual(before)
})
