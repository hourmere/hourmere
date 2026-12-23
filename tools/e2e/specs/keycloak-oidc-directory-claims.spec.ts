import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { sql } from 'kysely'
import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { createFixtures } from '../../../packages/scheduling/src/testing.ts'
import { selectAdminLanguage } from '../account-menu.ts'
import {
  button,
  clickPrivate,
  expectSession,
  openMemberSettings,
  proveMailbox,
  readFixtureApi,
  signInAtKeycloak,
  signInUrl,
  signInWithEmail,
  signOut,
  startMemberLink,
  submitKeycloakLogin,
  switchToFixtureTeam,
} from '../keycloak/browser.ts'
import {
  expect,
  type KeycloakFixture,
  OIDC_CALLBACK_PATH,
  OIDC_COMPLETE_PATH,
  test,
} from '../keycloak/fixture.ts'

const provider = 'Fixture Keycloak'
const attach = 'Attach directory account'
const directoryPanel = (page: Page) =>
  page.getByRole('region', { name: /^(Directory claims|目录认领)$/ })
const memberPanel = (page: Page) =>
  page.getByRole('region', { name: /^(Your team sign-in|你的团队登录方式)$/ })
const linkPath = (app: KeycloakFixture) => `/api/v1/team/sso/providers/${app.providerId}/link`
const releaseOn = { scimProvisioningEnabled: true, oidcEnabled: undefined }
const rollbackSettings = [
  {
    settings: { scimProvisioningEnabled: false, oidcEnabled: undefined },
    startError: 'scim_resources_disabled',
    completion: { status: 400, error: 'sso_oidc_completion_invalid' },
  },
  {
    settings: { scimProvisioningEnabled: true, oidcEnabled: false },
    startError: 'sso_disabled',
    completion: { status: 404, error: 'sso_disabled' },
  },
] as const

async function postFromBrowser(
  page: Page,
  app: KeycloakFixture,
  path: string,
  body: Record<string, string | number>,
) {
  return page.evaluate(
    async ({ path, team, body }) => {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Expected-Organization-Id': team },
        body: JSON.stringify(body),
      })
      const error = (await response.json().catch(() => null))?.error
      return { status: response.status, error }
    },
    { path, team: app.teamId, body },
  )
}

async function visitTeamSettings(page: Page, app: KeycloakFixture, email: string, userId: string) {
  await page.goto(`${app.url}/sign-in`)
  await signInWithEmail(page, app, email)
  await expectSession(page, app, userId, true)
  await switchToFixtureTeam(page, app)
  await page.goto(`${app.url}/app/team/settings`)
  await expect(page.getByRole('heading', { name: 'Team settings', exact: true })).toBeVisible()
}

async function claimState(app: KeycloakFixture, scimUserId: string) {
  return app.db
    .selectFrom('scim_users as u')
    .innerJoin('scim_user_claims as c', 'c.scim_user_id', 'u.id')
    .select([
      'u.linked_user_id',
      'u.linked_member_id',
      'u.admission_revision',
      'c.id',
      'c.purpose',
      'c.invitation_id',
      'c.completed_at',
      'c.invalidated_at',
      'c.created_at',
      'c.expires_at',
    ])
    .where('u.id', '=', scimUserId)
    .orderBy('c.created_at', 'desc')
    .orderBy('c.id', 'desc')
    .executeTakeFirstOrThrow()
}

async function expireClaim(app: KeycloakFixture, claimId: string) {
  await app.db
    .updateTable('scim_user_claims')
    .set({
      created_at: sql<Date>`clock_timestamp() - interval '49 hours'`,
      expires_at: sql<Date>`clock_timestamp() - interval '1 hour'`,
    })
    .where('id', '=', claimId)
    .executeTakeFirstOrThrow()
}

async function binding(app: KeycloakFixture) {
  return app.db
    .selectFrom('scim_connections')
    .select(['sso_provider_id', 'sso_binding_revision'])
    .where('organization_id', '=', app.teamId)
    .executeTakeFirstOrThrow()
}

async function captureState(page: Page, scope: Locator, state: string, content?: Locator) {
  const folder = process.env.HOURMERE_DIRECTORY_CLAIM_SCREENSHOTS
  if (!folder) return
  const width = page.viewportSize()?.width
  for (const language of ['en', 'zh-CN'] as const) {
    if (language === 'zh-CN') await selectAdminLanguage(page, language)
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    if (content) await expect(content).toBeVisible()
    await page.evaluate(async () => {
      await document.fonts.ready
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    })
    // Capture the entire panel, including when it is taller than a mobile viewport.
    const clip = await scope.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const x = Math.floor(box.left + window.scrollX)
      const y = Math.floor(box.top + window.scrollY)
      return {
        x,
        y,
        width: Math.ceil(box.right + window.scrollX) - x,
        height: Math.ceil(box.bottom + window.scrollY) - y,
      }
    })
    await page.screenshot({
      path: join(folder, `${state}-${language}-${width}.png`),
      fullPage: true,
      clip,
      animations: 'disabled',
      caret: 'hide',
      // Hide the content in place so redaction follows its position below the fold.
      style: `
        [data-private] {
          color: transparent !important;
          -webkit-text-fill-color: transparent !important;
          text-shadow: none !important;
        }
        code[data-private] { background-color: #cbd5e1 !important; }
      `,
    })
  }
  await selectAdminLanguage(page, 'en')
}

async function expectNoHorizontalOverflow(page: Page) {
  const viewport = page.viewportSize()
  const narrow = viewport?.width === 390
  if (narrow) await page.setViewportSize({ ...viewport, width: 320 })
  try {
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
  } finally {
    if (narrow) await page.setViewportSize(viewport)
  }
}

async function finishOwnerProof(page: Page, app: KeycloakFixture, screenshot?: string) {
  const proof = directoryPanel(page).locator('.sso-fresh-proof')
  await expect(proof.getByRole('heading')).toBeFocused()
  await expect(proof.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled()
  if (screenshot) await captureState(page, directoryPanel(page), screenshot)
  await proveMailbox(page, app, app.idp.linked.email)
  await expect(proof.getByRole('button', { name: 'Continue', exact: true })).toBeFocused()
  await proof.getByRole('button', { name: 'Continue', exact: true }).press('Enter')
}

test.use({ scimProvisioningEnabled: true, allowFixtureSignupDomain: true })

test('the owner sets, renews and clears the directory binding using fresh mailbox proofs', async ({
  page,
  keycloak: app,
}) => {
  const { id: scimUserId } = await app.provisionLinkableUser({ bindProvider: false })
  const before = await binding(app)
  expect(before.sso_provider_id).toBeNull()
  await visitTeamSettings(page, app, app.idp.linked.email, app.linkedUserId)

  const panel = directoryPanel(page)
  const picker = panel.getByRole('combobox', { name: 'SSO connection' })
  const save = panel.getByRole('button', { name: 'Save binding', exact: true })
  await expect(picker.getByRole('option', { name: provider })).toHaveCount(1)
  await expect(button(page, attach)).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
  await captureState(page, panel, 'owner-unbound')
  await picker.selectOption(app.providerId)
  await save.press('Enter')
  await expect(panel.getByRole('button', { name: 'Send verification email' })).toBeVisible()
  expect(await binding(app)).toEqual(before)
  await finishOwnerProof(page, app, 'owner-binding-proof')
  await expect(panel.getByText('Directory binding saved.', { exact: true })).toBeVisible()
  const bound = await binding(app)
  expect(bound).toEqual({
    sso_provider_id: app.providerId,
    sso_binding_revision: before.sso_binding_revision + 1,
  })
  await expect(panel.getByText(scimUserId, { exact: true })).toBeVisible()
  await captureState(page, panel, 'owner-bound')

  const { id: predecessorId, admission_revision: admissionRevision } = await claimState(
    app,
    scimUserId,
  )
  await expireClaim(app, predecessorId)
  const expired = await claimState(app, scimUserId)
  for (const { settings, startError } of rollbackSettings) {
    await app.reloadRollout(settings)
    const path = `/api/v1/organizations/${app.teamId}/provisioning/users/${scimUserId}/renew-claim`
    expect(
      await postFromBrowser(page, app, path, {
        predecessorClaimId: predecessorId,
        expectedAdmissionRevision: admissionRevision,
        expectedBindingRevision: bound.sso_binding_revision,
      }),
    ).toEqual({ status: 404, error: startError })
    expect(await claimState(app, scimUserId)).toEqual(expired)
    expect(await binding(app)).toEqual(bound)
  }
  await app.reloadRollout(releaseOn)
  await page.reload()
  const renew = panel.getByRole('button', { name: `Renew claim for ${scimUserId}`, exact: true })
  await expect(panel.getByText('Claim expired', { exact: true })).toBeVisible()
  await expect(renew).toBeVisible()
  await captureState(page, panel, 'owner-expired')
  await renew.press('Enter')
  await expect(panel.getByRole('button', { name: 'Send verification email' })).toBeVisible()
  expect((await claimState(app, scimUserId)).id).toBe(predecessorId)
  await finishOwnerProof(page, app, 'owner-renewal-proof')
  await expect(panel.getByText('Directory claim renewed.', { exact: true })).toBeVisible()
  await expect(renew).toHaveCount(0)
  const successor = await claimState(app, scimUserId)
  expect(successor.id).not.toBe(predecessorId)
  expect(successor).toMatchObject({
    linked_member_id: null,
    completed_at: null,
    invitation_id: null,
    purpose: 'sso_enrollment',
  })
  expect(successor.expires_at.getTime() - successor.created_at.getTime()).toBe(48 * 60 * 60 * 1000)
  const retiredClaim = await app.db
    .selectFrom('scim_user_claims')
    .select('invalidated_at')
    .where('id', '=', predecessorId)
    .executeTakeFirstOrThrow()
  expect(retiredClaim.invalidated_at).toBeInstanceOf(Date)
  await captureState(page, panel, 'owner-renewed')

  await picker.selectOption('')
  await save.press('Enter')
  await finishOwnerProof(page, app)
  await expect(panel.getByText('Directory binding saved.', { exact: true })).toBeVisible()
  expect(await binding(app)).toEqual({
    sso_provider_id: null,
    sso_binding_revision: bound.sso_binding_revision + 1,
  })
  expect(await claimState(app, scimUserId)).toEqual(successor)
  await expect(picker).toHaveValue('')
  await captureState(page, panel, 'owner-cleared')
})

test('an administrator sees expired claims and the selected provider with no write controls', async ({
  page,
  keycloak: app,
}) => {
  const { id: scimUserId } = await app.provisionLinkableUser()
  await expireClaim(app, (await claimState(app, scimUserId)).id)
  await createFixtures(app.db).member(app.personal.userId, app.teamId, 'admin')
  await visitTeamSettings(page, app, app.personal.email, app.personal.userId)

  const panel = directoryPanel(page)
  await expect(panel.getByText(scimUserId, { exact: true })).toBeVisible()
  await expect(panel.getByText(provider, { exact: true })).toBeVisible()
  await expect(panel.getByText('Claim expired', { exact: true })).toBeVisible()
  await expect(
    panel.getByText('Ask a team owner to renew this claim.', { exact: true }),
  ).toBeVisible()
  await expect(panel.getByRole('combobox')).toHaveCount(0)
  await expect(panel.getByRole('button', { name: /save binding|renew claim/i })).toHaveCount(0)
  await expect(button(page, attach)).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
  await captureState(page, panel, 'administrator-read-only')
})

test('a separately signed-in member confirms the intended directory User through Keycloak', async ({
  page,
  keycloak: app,
}) => {
  const directoryUser = await app.provisionLinkableUser({ bindProvider: false })
  const scimUserId = directoryUser.id
  const initial = await claimState(app, scimUserId)
  expect(initial).toMatchObject({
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
  const { email, subject, username } = app.idp.linkable
  await openMemberSettings(page, app)
  await expect(button(page, 'Link account (Fixture Keycloak)')).toBeVisible()
  await expect(button(page, attach)).toHaveCount(0)
  await signOut(page, app)

  await visitTeamSettings(page, app, app.idp.linked.email, app.linkedUserId)
  await directoryPanel(page)
    .getByRole('combobox', { name: 'SSO connection' })
    .selectOption(app.providerId)
  await button(page, 'Save binding').press('Enter')
  await finishOwnerProof(page, app)
  await expect(
    directoryPanel(page).getByText('Directory binding saved.', { exact: true }),
  ).toBeVisible()
  expect((await binding(app)).sso_provider_id).toBe(app.providerId)
  await signOut(page, app)

  await openMemberSettings(page, app)
  const before = await app.account(email)
  expect(before).toMatchObject({ teamRole: 'member', linkedSubjects: [], sessionCount: 1 })
  await expect(directoryPanel(page)).toHaveCount(0)
  const panel = memberPanel(page)
  await expect(button(page, attach)).toBeVisible()
  await captureState(page, panel, 'member-available')
  await button(page, attach).press('Enter')
  await expect(panel.getByText(/suspend or remove your access to this team/i)).toBeVisible()
  const userId = panel.getByRole('textbox', { name: 'Directory User ID (optional)' })
  await expect(userId).toBeFocused()
  await userId.fill(scimUserId)
  await captureState(page, panel, 'member-consent')
  await button(page, 'Verify and continue').press('Enter')
  await expect(button(page, 'Continue')).toBeDisabled()
  await captureState(page, panel, 'member-mailbox-proof')
  await proveMailbox(page, app, email)
  await button(page, 'Continue').press('Enter')
  await clickPrivate(
    panel.getByRole('link', { name: 'Continue to identity provider', exact: true }),
  )

  const [callback] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url())
      return (
        url.origin === app.url &&
        url.pathname === OIDC_CALLBACK_PATH.replace(':providerId', app.providerId)
      )
    }),
    submitKeycloakLogin(page, app, username),
  ])
  expect(callback.status()).toBe(302)
  const location = await callback.headerValue('location')
  const callbackUrl = location && URL.parse(location, app.url)
  const attemptId = callbackUrl && new URLSearchParams(callbackUrl.hash.slice(1)).get('sso-link')
  if (!attemptId) throw new Error('The OIDC callback did not stage the fixture attachment')
  const confirm = button(page, 'Confirm directory attachment')
  await expect(confirm).toBeVisible()
  await expect(
    panel.getByRole('heading', { name: 'Confirm your directory attachment' }),
  ).toBeFocused()
  const confirmationCopy = panel.getByText(
    /^(Attach the directory record verified for .* using Fixture Keycloak\?|要通过 Fixture Keycloak 关联)/,
  )
  await expect(confirmationCopy).toBeVisible()
  expect(app.tokenExchanges()).toEqual(['issued'])
  expect(await claimState(app, scimUserId)).toEqual(initial)
  expect(await app.account(email)).toEqual(before)
  await expectNoHorizontalOverflow(page)
  await captureState(page, panel, 'member-oidc-confirmation', confirmationCopy)
  for (const { settings, startError, completion } of rollbackSettings) {
    await app.reloadRollout(settings)
    expect(await (await readFixtureApi(page, `${app.url}/api/v1/instance`)).json()).toMatchObject({
      scimProvisioningEnabled: settings.scimProvisioningEnabled,
      ssoOidcEnabled: settings.oidcEnabled !== false,
      ssoSamlEnabled: true,
    })
    expect(
      await postFromBrowser(page, app, linkPath(app), {
        claimIntent: 'scim_enrollment',
        scimUserId,
      }),
    ).toEqual({ status: 404, error: startError })
    expect(await postFromBrowser(page, app, OIDC_COMPLETE_PATH, { attemptId })).toEqual(completion)
    const read = await directoryUser.read()
    if (settings.scimProvisioningEnabled) {
      expect(read).toEqual({ status: 200, body: directoryUser.created })
    } else {
      expect(read.status).toBe(404)
    }
    expect(await claimState(app, scimUserId)).toEqual(initial)
    expect(await app.account(email)).toEqual(before)
  }
  await app.reloadRollout(releaseOn)
  await confirm.press('Enter')
  await expect(panel.getByText('Directory account attached.', { exact: true })).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Your team sign-in', exact: true })).toBeFocused()
  const attached = await claimState(app, scimUserId)
  expect(attached).toEqual({
    ...initial,
    linked_user_id: app.linkableUserId,
    linked_member_id: member.id,
    completed_at: expect.any(Date),
  })
  expect(await app.account(email)).toEqual({ ...before, linkedSubjects: [subject] })
  expect(await directoryUser.read()).toEqual({ status: 200, body: directoryUser.created })
  expect(
    await app.db
      .selectFrom('audit_events')
      .select(['actor_id', 'credential_type', 'details'])
      .where('organization_id', '=', app.teamId)
      .where('target_id', '=', scimUserId)
      .where('action', '=', 'scim_user.claimed')
      .execute(),
  ).toEqual([{ actor_id: app.linkableUserId, credential_type: 'session', details: {} }])
  await captureState(page, panel, 'member-attached')

  for (const { settings } of rollbackSettings) {
    await app.reloadRollout(settings)
    expect(await claimState(app, scimUserId)).toEqual(attached)
    expect(await app.account(email)).toEqual({ ...before, linkedSubjects: [subject] })
  }
  await app.reloadRollout(releaseOn)
  expect(await postFromBrowser(page, app, OIDC_COMPLETE_PATH, { attemptId })).toEqual({
    status: 400,
    error: 'sso_oidc_completion_invalid',
  })

  await page.reload()
  await expect(panel.getByRole('button', { name: `Unlink account (${provider})` })).toBeVisible()
  await expect(button(page, attach)).toHaveCount(0)
})

test('ordinary Keycloak linking leaves a matching directory User pending', async ({
  page,
  context,
  keycloak: app,
}) => {
  const directoryUser = await app.provisionLinkableUser()
  const before = await claimState(app, directoryUser.id)
  const { email, subject, username } = app.idp.linkable
  await openMemberSettings(page, app)
  await expect(button(page, attach)).toBeVisible()
  const account = await app.account(email)

  await startMemberLink(page, app, email)
  await submitKeycloakLogin(page, app, username)
  await expect(page.getByRole('heading', { name: 'Confirm your SSO link' })).toBeVisible()
  await button(page, 'Confirm link').click()
  await expect(page.getByText('Sign-in method linked.', { exact: true })).toBeVisible()
  expect(await app.account(email)).toEqual({ ...account, linkedSubjects: [subject] })
  expect(await claimState(app, directoryUser.id)).toEqual(before)
  expect(await directoryUser.read()).toEqual({ status: 200, body: directoryUser.created })

  await app.reloadRollout({ scimProvisioningEnabled: false, oidcEnabled: undefined })
  expect((await directoryUser.read()).status).toBe(404)
  await signOut(page, app)
  await context.clearCookies()
  await page.goto(signInUrl(app))
  await signInAtKeycloak(page, app, username)
  await expectSession(page, app, app.linkableUserId, false)
  expect(app.tokenExchanges()).toEqual(['issued', 'issued'])
  expect(await claimState(app, directoryUser.id)).toEqual(before)
  expect(
    await app.db
      .selectFrom('audit_events')
      .select('id')
      .where('target_id', '=', directoryUser.id)
      .where('action', '=', 'scim_user.claimed')
      .execute(),
  ).toEqual([])
})

test.describe('with a SAML binding', () => {
  test.use({ protocol: 'saml' })

  test('production offers directory attachment through the explicitly bound SAML provider', async ({
    page,
    keycloak: app,
  }) => {
    const { id: scimUserId } = await app.provisionLinkableUser()
    const before = await claimState(app, scimUserId)
    expect((await binding(app)).sso_provider_id).toBe(app.providerId)
    const instance = await openMemberSettings(page, app)
    expect(instance).toMatchObject({
      scimProvisioningEnabled: true,
      ssoOidcEnabled: true,
      ssoSamlEnabled: true,
    })
    await expect(button(page, 'Link account (Fixture Keycloak)')).toBeVisible()
    await expect(button(page, attach)).toBeVisible()
    expect(
      await postFromBrowser(page, app, linkPath(app), {
        claimIntent: 'scim_enrollment',
        scimUserId,
      }),
    ).toEqual({ status: 403, error: 'sso_reauthentication_required' })
    expect(await claimState(app, scimUserId)).toEqual(before)
  })
})

test('an unrelated team’s settings do not offer directory attachment or expose the other team’s claims', async ({
  page,
  keycloak: app,
}) => {
  const { id: scimUserId } = await app.provisionLinkableUser()
  const fixtures = createFixtures(app.db)
  const otherName = 'unrelated-team'
  const otherTeam = await fixtures.organization(otherName)
  await fixtures.member(app.linkableUserId, otherTeam, 'member')
  await openMemberSettings(page, app)
  await expect(button(page, attach)).toBeVisible()
  const space = page.getByRole('button', { name: /^Switch space/ })
  await space.click()
  await page.getByRole('menuitemradio', { name: otherName, exact: true }).click()
  await expect(space).toContainText(otherName)
  await page.goto(`${app.url}/app/team/settings#enterprise-settings`)
  const me = await readFixtureApi(page, `${app.url}/api/v1/me`)
  expect(me.status()).toBe(200)
  expect((await me.json()).organization).toMatchObject({ id: otherTeam, personal: false })
  const panel = memberPanel(page)
  await expect(
    panel.getByText('No team sign-in methods are available.', { exact: true }),
  ).toBeVisible()
  await expect(button(page, attach)).toHaveCount(0)
  await expect(directoryPanel(page)).toHaveCount(0)
  await expect(page.getByText(scimUserId, { exact: true })).toHaveCount(0)
  await captureState(page, panel, 'unrelated-team')
})

test('a nonmatching directory User gets a mailbox challenge and a generic refusal', async ({
  page,
  keycloak: app,
}) => {
  const { id: scimUserId } = await app.provisionLinkableUser()
  const before = await claimState(app, scimUserId)
  await openMemberSettings(page, app)
  const panel = memberPanel(page)
  await button(page, attach).press('Enter')
  await panel.getByRole('textbox', { name: 'Directory User ID (optional)' }).fill(randomUUID())
  await button(page, 'Verify and continue').press('Enter')
  await expect(button(page, 'Continue')).toBeDisabled()
  await proveMailbox(page, app, app.idp.linkable.email)
  await button(page, 'Continue').press('Enter')
  await expect(panel.getByRole('alert')).toHaveText(
    'This directory attachment could not be completed. Start again.',
  )
  await expect(panel.getByRole('link', { name: 'Continue to identity provider' })).toHaveCount(0)
  expect(app.tokenExchanges()).toEqual([])
  expect(await claimState(app, scimUserId)).toEqual(before)
  await captureState(page, panel, 'member-refused')
})

if (process.env.HOURMERE_DIRECTORY_CLAIM_SCREENSHOTS) {
  test('capture directory claim read states using fixture responses', async ({
    page,
    keycloak: app,
  }) => {
    test.setTimeout(90_000)
    await app.provisionLinkableUser()
    const connection = await app.db
      .selectFrom('scim_connections')
      .select(['id', 'sso_binding_revision'])
      .where('organization_id', '=', app.teamId)
      .executeTakeFirstOrThrow()
    const examples = {
      awaiting_member_confirmation: 'Awaiting member confirmation',
      role_ineligible: 'Role ineligible',
      awaiting_invitation_acceptance: 'Awaiting invitation acceptance',
      resolve_duplicate_invitations: 'Resolve duplicate invitations',
      replace_invitation: 'Replace invitation',
      competing_directory_entries: 'Competing directory entries',
      expired: 'Claim expired',
      invalidated: 'Claim invalidated',
      retired: 'Directory record retired',
      completed: 'Directory account attached',
      directory_inactive: 'Directory record inactive',
      pending: 'Claim pending',
      future_status: 'Claim status unavailable',
    }
    const release = Promise.withResolvers<void>()
    const now = Date.now()
    const hour = 60 * 60 * 1000
    let state: 'loading' | 'forbidden' | 'failure' | 'empty' | 'status-list' = 'loading'
    const path = `/api/v1/organizations/${app.teamId}/provisioning/sso-binding`
    await page.route(
      (url) => url.origin === app.url && url.pathname === path,
      async (route) => {
        if (state === 'loading') await release.promise
        if (state === 'forbidden') {
          return route.fulfill({ status: 403, json: { error: 'team_management_access_denied' } })
        }
        if (state === 'failure') {
          return route.fulfill({ status: 500, json: { error: 'internal_error' } })
        }
        const payload: components['schemas']['ScimSsoBindingRead'] = {
          connectionId: connection.id,
          providerId: app.providerId,
          revision: connection.sso_binding_revision,
          claims: {
            providerAvailable: state === 'empty',
            nextCursor: state === 'status-list' ? randomUUID() : null,
            items:
              state === 'status-list'
                ? Object.keys(examples).map((status) => ({
                    status,
                    scimUserId: randomUUID(),
                    expiresAt: new Date(
                      now + (status === 'expired' ? -hour : 48 * hour),
                    ).toISOString(),
                    renewable: false,
                    relatedScimUserIds:
                      status === 'competing_directory_entries' ? [randomUUID(), randomUUID()] : [],
                  }))
                : [],
          },
        }
        return route.fulfill({ json: payload })
      },
    )
    const panel = directoryPanel(page)
    try {
      await visitTeamSettings(page, app, app.idp.linked.email, app.linkedUserId)
      await expect(panel.getByRole('status', { name: 'Loading directory claims…' })).toBeVisible()
      await captureState(page, panel, 'ui-fixture-loading')
    } finally {
      state = 'forbidden'
      release.resolve()
    }
    await expect(
      panel.getByText('Directory claim settings are unavailable in this team.', { exact: true }),
    ).toBeVisible()
    await captureState(page, panel, 'ui-fixture-forbidden')

    state = 'failure'
    await page.reload()
    await expect(panel.getByRole('alert')).toHaveText('Could not load directory claims.')
    await captureState(page, panel, 'ui-fixture-read-failure')

    state = 'empty'
    await panel.getByRole('button', { name: 'Try again', exact: true }).press('Enter')
    await expect(
      panel.getByText('No directory claims on this page.', { exact: true }),
    ).toBeVisible()
    await captureState(page, panel, 'ui-fixture-empty')

    state = 'status-list'
    await page.reload()
    for (const label of Object.values(examples)) {
      await expect(panel.getByText(label, { exact: true })).toBeVisible()
    }
    await expectNoHorizontalOverflow(page)
    await captureState(page, panel, 'ui-fixture-status-list')
  })
}
