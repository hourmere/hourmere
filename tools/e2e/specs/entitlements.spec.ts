import type { Page } from '@playwright/test'
import { openAdminNavigation } from '../admin-menu.ts'
import { prepareAuditLocale } from '../audit-pages.ts'
import { expect, type FixtureApp, test } from '../fixtures.ts'

async function openSpace(page: Page, app: FixtureApp, mobile: boolean, path: string) {
  await app.auditSignIn(true, mobile ? 'zh-CN' : 'en', 'team')
  const locale: 'zh-CN' | 'en-US' = mobile ? 'zh-CN' : 'en-US'
  await page.addInitScript(prepareAuditLocale, locale)
  await page.emulateMedia({ colorScheme: mobile ? 'dark' : 'light' })
  if (mobile) await page.setViewportSize({ width: 320, height: 720 })
  const discovered = discovery(page, app)
  await page.goto(`${app.url}/app/${path}`)
  return discovered
}

async function discovery(page: Page, app: FixtureApp) {
  const response = await page.waitForResponse(`${app.url}/api/v1/me`)
  expect(response.status()).toBe(200)
  const { organization } = await response.json()
  const { id, entitlements } = organization
  expect(Object.keys(entitlements).sort()).toEqual(['features', 'limits', 'plan', 'revision'])
  const direct = await page.request.get(`${app.url}/api/v1/organizations/${id}/entitlements`)
  expect(direct.status()).toBe(200)
  expect(await direct.json()).toEqual(entitlements)
  return { id, entitlements }
}

async function switchSpace(page: Page, app: FixtureApp, personal: boolean) {
  const trigger = page.getByRole('button', { name: /^(Switch space|切换空间)/ })
  await trigger.press('Enter')
  const items = page.getByRole('menuitemradio')
  await expect(items).toHaveCount(2)
  await page.keyboard.press(personal ? 'Home' : 'End')
  await expect(personal ? items.first() : items.last()).toBeFocused()
  const discovered = discovery(page, app)
  await page.keyboard.press('Enter')
  await expect(trigger).toBeFocused()
  return discovered
}

async function expectHint(page: Page, key: 'team.members' | 'team.analytics', chinese: boolean) {
  const hint = page.locator(`[data-entitlement="${key}"]`).first()
  await expect(hint).toBeVisible()
  const text =
    key === 'team.members'
      ? chinese
        ? /1 名成员/
        : /Member limit.*1/
      : chinese
        ? /团队分析/
        : /Team analytics/
  await expect(hint).toContainText(text)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()?.width ?? 0,
  )
}

test.describe('Cloud plan discovery', () => {
  test.use({ attribution: { deployment: 'cloud', personal: 'pro', team: 'free' } })

  test('keyboard space switches replace the active plan and seat hint', async ({
    page,
    app,
  }, info) => {
    const mobile = info.project.name === 'mobile'
    const team = await openSpace(page, app, mobile, 'team/members')
    expect(team.entitlements).toMatchObject({
      plan: 'free',
      limits: { 'team.members': 1, 'api.requestsPerMinute': 60 },
      features: { 'team.analytics': false },
    })
    await expectHint(page, 'team.members', mobile)

    const personal = await switchSpace(page, app, true)
    expect(personal.id).not.toBe(team.id)
    expect(personal.entitlements).toMatchObject({
      plan: 'pro',
      limits: { 'api.requestsPerMinute': 600 },
      features: { 'branding.hideAttribution': true },
    })
    await expect(page).toHaveURL(`${app.url}/app/settings`)
    await expect(page.locator('[data-entitlement="team.members"]')).toHaveCount(0)
    expect(await switchSpace(page, app, false)).toEqual(team)
    await openAdminNavigation(page)
    await page.getByRole('link', { name: /^(Team members|团队成员)$/ }).press('Enter')
    await expect(page).toHaveURL(`${app.url}/app/team/members`)
    await expectHint(page, 'team.members', mobile)
  })
})

test.describe('Cloud downgrade', () => {
  test.use({ attribution: { deployment: 'cloud', personal: null, team: 'team' } })

  test('a denied report refreshes the plan, and clearing it restores the report', async ({
    page,
    app,
  }, info) => {
    const mobile = info.project.name === 'mobile'
    const team = await openSpace(page, app, mobile, 'analytics')
    expect(team.entitlements).toMatchObject({ plan: 'team', features: { 'team.analytics': true } })
    const totals = page.locator('dl.metric-cards')
    await expect(totals).toBeVisible()
    await expect(page.locator('[data-entitlement]')).toHaveCount(0)

    await app.setTeamPlan('pro')
    const denied = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v1/analytics/bookings',
    )
    const refreshed = discovery(page, app)
    await page.locator('.analytics-filters button[type="submit"]').press('Enter')
    const response = await denied
    expect(response.status()).toBe(403)
    expect(await response.json()).toEqual({ error: 'entitlement_denied', key: 'team.analytics' })
    expect(await refreshed).toMatchObject({
      id: team.id,
      entitlements: { plan: 'pro', revision: 2, features: { 'team.analytics': false } },
    })
    await expectHint(page, 'team.analytics', mobile)
    await expect(totals).toHaveCount(0)
    await expect(
      page.getByText(/Your current team role|你当前的团队角色|entitlement_denied/),
    ).toHaveCount(0)

    await app.setTeamPlan(null)
    const cleared = discovery(page, app)
    await page.reload()
    expect(await cleared).toMatchObject({
      id: team.id,
      entitlements: { plan: null, revision: 3, limits: { 'api.requestsPerMinute': null } },
    })
    await expect(totals).toBeVisible()
    await expect(page.locator('[data-entitlement]')).toHaveCount(0)
  })
})

test.describe('Self-hosted discovery', () => {
  test.use({ attribution: { deployment: 'self-hosted', personal: 'pro', team: 'free' } })

  test('a stored Free plan does not affect team analytics', async ({ page, app }, info) => {
    const team = await openSpace(page, app, info.project.name === 'mobile', 'analytics')
    expect(team.entitlements).toMatchObject({
      plan: null,
      features: { 'team.analytics': true },
      limits: { 'api.requestsPerMinute': null },
    })
    await expect(page.locator('dl.metric-cards')).toBeVisible()
    await expect(page.locator('[data-entitlement]')).toHaveCount(0)
  })
})
