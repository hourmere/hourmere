import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { axeTags } from '../a11y.ts'
import { openAdminNavigation } from '../admin-menu.ts'
import { expect, type FixtureApp, test } from '../fixtures.ts'

test.use({ attribution: { deployment: 'cloud', personal: 'free', team: 'team' } })

type Domain = components['schemas']['BookingDomain']
const hostname = `booking-${'long'.repeat(13)}.customer.org`
const target = 'domains.operator.org'
const proof = (revision: number) => `hourmere-booking=${'x'.repeat(42)}${revision}`

function pending(): Domain {
  return {
    id: randomUUID(),
    revision: 1,
    name: hostname,
    state: 'pending',
    txtName: `_hourmere-booking.${hostname}`,
    cnameTarget: target,
    challengeExpiresAt: new Date(Date.now() + 48 * 3600000).toISOString(),
    nextCheckAt: new Date().toISOString(),
    generationExpiresAt: null,
    proofExpiresAt: null,
    lastCheckedAt: null,
    lastCheckOutcome: null,
    tlsNotAfter: null,
  }
}

// The HTTP fixture cannot enable HTTPS domain management. Keep the real session,
// membership, plan changes and space switch. Simulate the opt-in and claim API only.
async function setup(page: Page, app: FixtureApp, mobile: boolean, language: 'en' | 'zh-CN') {
  if (mobile) await page.setViewportSize({ width: 320, height: 720 })
  await page.emulateMedia({ colorScheme: mobile ? 'dark' : 'light' })
  await app.auditSignIn(true, language, 'team')
  const session = await page.request.get(`${app.url}/api/v1/me`)
  const {
    organization: { id: teamId },
    personalOrganizationId: personalId,
  } = await session.json()
  const url = (id: string) => `${app.url}/api/v1/organizations/${id}/booking-domain`
  await page.route(`${app.url}/api/v1/instance`, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    await route.fulfill({
      response,
      json: { ...(await response.json()), customDomainsEnabled: true },
    })
  })
  await page.route(`${app.url}/api/v1/me`, async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const json = await response.json()
    const policy = json.organization.entitlements
    policy.features['domain.custom'] = policy.plan === 'team'
    await route.fulfill({ response, json })
  })
  await page.route(url(personalId), (route) =>
    route.fulfill({ json: { allowed: false, domain: null } }),
  )
  const panel = page.getByRole('region', {
    name: language === 'en' ? 'Custom booking domain' : '自定义预约域名',
    exact: true,
  })
  const button = (name: string) => panel.getByRole('button', { name, exact: true })
  return { teamId, endpoint: url(teamId), panel, button }
}

test('a keyboard user can retry, connect, copy both records, rotate and disconnect', async ({
  page,
  app,
  isMobile,
}) => {
  const { teamId, endpoint, panel, button } = await setup(page, app, isMobile, 'en')
  const claim = pending()
  let unavailable = true
  let domain: Domain | null = null
  const writes: unknown[] = []
  await page.route(
    (url) => url.origin + url.pathname === endpoint || url.href === `${endpoint}/challenges`,
    async (route) => {
      const request = route.request()
      if (request.method() === 'GET') {
        if (unavailable)
          return route.fulfill({ status: 503, json: { error: 'service_unavailable' } })
        return route.fulfill({ json: { allowed: true, domain } })
      }
      const space = request.headers()['x-expected-organization-id']
      if (request.method() === 'POST' && request.url() === `${endpoint}/challenges`) {
        writes.push({ space, body: request.postDataJSON() })
        domain = domain ? { ...domain, revision: domain.revision + 1 } : claim
        return route.fulfill({ json: { domain, txtValue: proof(domain.revision) } })
      }
      if (request.method() === 'DELETE') {
        writes.push({ space, query: Object.fromEntries(new URL(request.url()).searchParams) })
        domain = null
        return route.fulfill({ status: 204 })
      }
      await route.abort()
    },
  )
  // Keep all synthetic writes in this page instead of touching the shared system clipboard.
  await page.addInitScript(() => {
    let value = ''
    navigator.clipboard.writeText = async (text) => {
      value = text
    }
    navigator.clipboard.readText = async () => value
  })
  await page.goto(`${app.url}/app/team/settings`)
  await expect(panel).toContainText('Domain status is temporarily unavailable.')
  await expect(panel.getByRole('textbox')).toHaveCount(0)
  await expect(panel).not.toContainText('upgrade')
  unavailable = false
  await button('Retry').press('Enter')
  const input = panel.getByRole('textbox', { name: 'Booking hostname' })
  await input.fill(hostname.toUpperCase())
  await input.press('Tab')
  await expect(button('Review hostname')).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(hostname)
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Connect domain' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(panel).toContainText('Domain pending verification')
  expect(writes).toEqual([{ space: teamId, body: { name: hostname, expectedRevision: 0 } }])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const scan = await new AxeBuilder({ page }).include('.booking-domain').withTags(axeTags).analyze()
  expect(scan.passes.length).toBeGreaterThan(0)
  expect(scan.violations.map(({ id, impact }) => ({ id, impact }))).toEqual([])
  async function copy(name: string, value: string) {
    await button(name).press('Enter')
    expect(
      await page.evaluate(
        async (expected) => (await navigator.clipboard.readText()) === expected,
        value,
      ),
    ).toBe(true)
  }
  await copy('Copy TXT name', `_hourmere-booking.${hostname}`)
  await copy('Copy TXT value', proof(1))
  await copy('Copy CNAME name', hostname)
  await copy('Copy CNAME target', target)
  await button('Rotate proof').press('Enter')
  await dialog.getByRole('button', { name: 'Confirm rotation' }).press('Enter')
  await expect
    .poll(() => panel.evaluate((el, value) => !!el.textContent?.includes(value), proof(2)))
    .toBe(true)
  await copy('Copy TXT value', proof(2))
  const id = claim.id
  expect(writes[1]).toEqual({ space: teamId, body: { id, expectedRevision: 1 } })

  const trigger = page.getByRole('button', { name: /^Switch space/ })
  async function switchSpace(key: 'Home' | 'End') {
    await trigger.press('Enter')
    await expect(page.getByRole('menuitemradio')).toHaveCount(2)
    await page.keyboard.press(key)
    await page.keyboard.press('Enter')
  }
  await switchSpace('Home')
  await expect(panel).toContainText('upgrade to Pro or Team')
  await expect(panel).toContainText('Self-hosted installations need no paid plan')
  await expect(panel).not.toContainText(hostname)
  await expect(button('Copy TXT value')).toHaveCount(0)
  expect(
    await page.evaluate(
      (value) =>
        [
          document.body.textContent,
          location.href,
          JSON.stringify(history.state),
          JSON.stringify(localStorage),
          JSON.stringify(sessionStorage),
        ].some((text) => text?.includes(value)),
      proof(2),
    ),
  ).toBe(false)
  await switchSpace('End')
  await expect(trigger).toContainText('FixtureTeam')
  await openAdminNavigation(page)
  await page.getByRole('link', { name: 'Team settings', exact: true }).press('Enter')
  await expect(panel).toContainText('The TXT value is hidden.')
  await expect(button('Copy TXT value')).toHaveCount(0)
  await button('Disconnect domain').press('Enter')
  await page.keyboard.press('Escape')
  await expect(button('Disconnect domain')).toBeFocused()
  expect(writes).toHaveLength(2)
  await button('Disconnect domain').press('Enter')
  await dialog.getByRole('button', { name: 'Confirm disconnect' }).press('Enter')
  await expect(panel).toContainText('Domain disconnected.')
  expect(writes[2]).toEqual({ space: teamId, query: { id, expectedRevision: '2' } })
  await expect(input).toHaveValue('')
})

test('inspect statuses, keep disconnect after downgrade and hide the claim after access loss', async ({
  page,
  app,
  isMobile,
}) => {
  const { endpoint, panel, button } = await setup(page, app, isMobile, 'zh-CN')
  const domain = pending()
  let allowed = true
  let forbidden = false
  await page.route(endpoint, (route) =>
    forbidden
      ? route.fulfill({ status: 403, json: { error: 'team_management_access_denied' } })
      : route.fulfill({ json: { allowed, domain } }),
  )
  await page.route(`${endpoint}/challenges`, (route) => {
    allowed = false
    return route.fulfill({
      status: 403,
      json: { error: 'entitlement_denied', key: 'domain.custom' },
    })
  })
  await page.goto(`${app.url}/app/team/settings`)
  await expect(panel).toContainText('域名待验证')
  await expect(panel).toContainText('暂时无法确认此域名能否提供预约服务')
  domain.challengeExpiresAt = null
  domain.lastCheckedAt = new Date().toISOString()
  domain.lastCheckOutcome = 'positive'
  domain.proofExpiresAt = new Date(Date.now() + 86400000).toISOString()
  domain.generationExpiresAt = new Date(Date.now() + 365 * 86400000).toISOString()
  async function refresh(state: string, label: string) {
    domain.state = state
    domain.revision++
    await button('刷新状态').press('Enter')
    await expect(panel).toContainText(label)
  }
  await refresh('verified', '域名已验证')
  domain.tlsNotAfter = new Date(Date.now() + 30 * 86400000).toISOString()
  await refresh('active', '域名已启用')
  await expect(panel).toContainText('DNS 记录匹配')
  await refresh('retiring', '域名正在停用')
  await refresh('released', '域名已释放')
  await refresh('future', '域名状态未知')
  await expect(button('更换验证值')).toHaveCount(0)
  await expect(button('断开域名')).toHaveCount(0)
  domain.lastCheckOutcome = 'failed'
  domain.proofExpiresAt = null
  await refresh('suspended', '域名已暂停')
  await expect(panel).toContainText('DNS 检查失败')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await button('更换验证值').press('Enter')
  await app.setTeamPlan('free')
  // A refresh from an earlier step may still be in flight with the previous plan.
  const refreshed = page.waitForResponse(
    async (response) =>
      response.url() === `${app.url}/api/v1/me` &&
      (await response.json()).organization.entitlements.plan === 'free',
  )
  await page.getByRole('dialog').getByRole('button', { name: '确认更换' }).press('Enter')
  await refreshed
  await expect(panel).toContainText('请升级到 Pro 或 Team')
  await expect(panel).toContainText('套餐降级或权益受限后')
  await expect(button('更换验证值')).toHaveCount(0)
  await expect(button('断开域名')).toBeVisible()
  forbidden = true
  await button('刷新状态').press('Enter')
  await expect(panel).toContainText('暂时无法获取域名状态')
  await expect(panel).not.toContainText(hostname)
  await expect(panel).not.toContainText('请升级到 Pro 或 Team')
  await expect(button('断开域名')).toHaveCount(0)
  await expect(panel.getByRole('textbox')).toHaveCount(0)
})
