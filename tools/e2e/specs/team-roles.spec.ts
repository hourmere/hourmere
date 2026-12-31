import type { Page } from '@playwright/test'
import { scanA11y } from '../a11y.ts'
import { settleAuditLayout } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { measureLayout } from '../layout.ts'
import { openRowMenu, rowActionNames, rowMenuTrigger } from '../row-menu.ts'

async function auditRoles(page: Page) {
  await page.evaluate(settleAuditLayout)
  const viewport = page.viewportSize()
  if (!viewport) throw new Error('The role review requires a viewport')
  expect(await page.evaluate(measureLayout, viewport)).toEqual([])
  const scan = await scanA11y(page)
  expect(scan.passes).toBeGreaterThan(0)
  expect(
    scan.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? '')),
  ).toEqual([])
}

for (const locale of ['en', 'zh-CN'] as const) {
  test(`team roles preserve owner protections and keyboard focus in ${locale}`, async ({
    page,
    app,
  }, testInfo) => {
    test.setTimeout(90_000)
    await app.auditSignIn(true, locale, 'team')
    await page.setViewportSize({
      width: testInfo.project.name === 'mobile' ? 320 : 1280,
      height: 1000,
    })
    await page.goto(`${app.url}/app/team/members`)
    const members = page.getByRole('region', { name: /^(Team members|团队成员)$/ })
    const row = members.getByRole('listitem').filter({ hasText: 'Second Required Host' })
    const ownerRow = members.getByRole('listitem').filter({ hasText: 'Fixture Host' })
    const roleActions = /^(Make admin|Make member|Remove member|设为管理员|设为成员|移除成员)[:：]/
    const ownerRoleActions = ownerRow.getByRole('button', { name: roleActions })
    const ownerIsProtected = async () => {
      await expect(ownerRoleActions).toHaveCount(0)
      const names = await rowActionNames(ownerRow)
      expect(names.length).toBeGreaterThan(0)
      expect(names.filter((name) => roleActions.test(name))).toEqual([])
    }
    // A narrow row offers the role change in its menu instead of as a button.
    const narrow = testInfo.project.name === 'mobile'
    const opener = (name: RegExp) =>
      narrow ? rowMenuTrigger(row) : row.getByRole('button', { name })
    const start = async (name: RegExp) => {
      if (!narrow) return opener(name).press('Enter')
      await expect(row.getByRole('button', { name })).toBeHidden()
      const menu = await openRowMenu(row)
      await menu.getByRole('menuitem', { name }).press('Enter')
    }
    await expect(row).toBeVisible()
    await ownerIsProtected()
    await expect(
      members.getByText(/Only owners can add or remove admins|只有所有者能设置或取消管理员/),
    ).toBeVisible()
    const promote = /^(Make admin|设为管理员)[:：]/
    await start(promote)
    const review = row.getByRole('dialog', { name: /^(Change team role|更改团队角色)$/ })
    await expect(review.getByRole('heading')).toBeFocused()
    await expect(review.getByRole('heading')).toBeInViewport()
    await expect(review).toContainText('Second Required Host')
    await auditRoles(page)
    await page.keyboard.press('Escape')
    await expect(review).toHaveCount(0)
    await expect(opener(promote)).toBeFocused()
    await start(promote)
    await expect(review.getByRole('heading')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(review.getByRole('button', { name: /^(Cancel|取消)$/ })).toBeFocused()
    await page.keyboard.press('Tab')
    const confirm = review.getByRole('button', { name: /^(Confirm role change|确认更改角色)$/ })
    await expect(confirm).toBeFocused()
    const promoted = page.waitForResponse((response) =>
      response.url().endsWith('/organization/update-member-role'),
    )
    await page.keyboard.press('Enter')
    const promotion = await promoted
    expect(promotion.status()).toBe(200)
    const member = (await promotion.json()) as { id: string; organizationId: string }
    expect(promotion.request().headers()['x-expected-organization-id']).toBe(member.organizationId)
    await expect(row.getByText(/^(Admin|管理员)$/)).toBeVisible()
    const demote = /^(Make member|设为成员)[:：]/
    await expect(opener(demote)).toBeFocused()
    await expect(row.getByRole('status')).toContainText(/Admin|管理员/)
    await auditRoles(page)

    await start(demote)
    await auditRoles(page)
    const demoted = page.waitForResponse((response) =>
      response.url().endsWith('/organization/update-member-role'),
    )
    await confirm.press('Enter')
    expect((await demoted).status()).toBe(200)
    await expect(row.getByText(/^(Member|成员)$/)).toBeVisible()
    await expect(opener(promote)).toBeFocused()
    await auditRoles(page)

    const list = await page.request.get(
      `${app.url}/api/auth/organization/list-members?organizationId=${member.organizationId}`,
    )
    expect(list.status()).toBe(200)
    const data = (await list.json()) as { members: { id: string; role: string }[] }
    const owner = data.members.find((item) => item.role === 'owner')
    if (!owner) throw new Error('The fixture must retain its owner')
    const denied = await page.request.post(`${app.url}/api/auth/organization/update-member-role`, {
      headers: { Origin: app.url, 'X-Expected-Organization-Id': member.organizationId },
      data: { organizationId: member.organizationId, memberId: owner.id, role: 'member' },
    })
    expect(denied.status()).toBe(403)
    expect((await denied.json()).code).toBe('TEAM_MANAGEMENT_ACCESS_DENIED')
    await page.reload()
    await expect(ownerRow.getByText(/^(Owner|所有者)$/)).toBeVisible()
    await ownerIsProtected()
  })
}
