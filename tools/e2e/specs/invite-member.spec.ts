import type { Page } from '@playwright/test'
import { closeAdminNavigation, openAdminNavigation } from '../admin-menu.ts'
import { prepareAuditLocale, settleAuditLayout } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { measureLayout } from '../layout.ts'
import { chooseRowAction, openRowMenu, rowMenuTrigger } from '../row-menu.ts'

const viewport = { width: 320, height: 568 }

async function fits(page: Page) {
  await page.evaluate(settleAuditLayout)
  const findings = await page.evaluate(measureLayout, viewport)
  expect(
    findings.filter((finding) =>
      ['document-overflow', 'element-overflow', 'scan-error'].includes(finding.code),
    ),
    'Invitation form and pending rows fit the 320px viewport',
  ).toEqual([])
}

for (const locale of ['en-US', 'zh-CN'] as const) {
  const chinese = locale === 'zh-CN'
  test(`member invitation queues through the keyboard at 320px ${locale}`, async ({
    page,
    app,
  }) => {
    await app.auditSignIn(true, locale, 'team')
    await page.addInitScript(prepareAuditLocale, locale)
    await page.setViewportSize(viewport)
    await page.goto(`${app.url}/app/team/members`)
    const form = page.getByRole('region', {
      name: chinese ? '邀请成员' : 'Invite member',
      exact: true,
    })
    await expect(form).toBeHidden()
    await page.getByRole('button', { name: chinese ? '邀请成员' : 'Invite member' }).press('Enter')
    const email = form.getByRole('textbox', { name: chinese ? '邮箱' : 'Email', exact: true })
    await expect(email).toBeFocused()
    await fits(page)
    await email.fill('invalid-address')
    await email.press('Enter')
    await expect(form.getByRole('alert')).toContainText(chinese ? '有效的邮箱' : 'valid email')
    await expect(email).toHaveValue('invalid-address')
    await fits(page)

    let prompted = false
    await openAdminNavigation(page)
    page.once('dialog', async (dialog) => {
      prompted = dialog.type() === 'confirm' && /未保存|unsaved/.test(dialog.message())
      await dialog.dismiss()
    })
    await page
      .getByRole('link', { name: chinese ? '我的预约' : 'My bookings', exact: true })
      .click()
    expect(prompted).toBe(true)
    await expect(email).toHaveValue('invalid-address')
    await closeAdminNavigation(page)

    await email.fill('invited-member@hourmere.invalid')
    await email.focus()
    await page.keyboard.press('Tab')
    await expect(
      form.getByRole('button', { name: chinese ? '邀请成员' : 'Invite member', exact: true }),
    ).toBeFocused()
    const queued = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/auth/organization/invite-member',
    )
    await page.keyboard.press('Enter')
    const response = await queued
    expect(response.status()).toBe(200)
    const invitation = (await response.json()) as {
      id: string
      role: string
      delivery: { state: string }
    }
    expect(invitation.role).toBe('member')
    expect(invitation.delivery.state).toBe('queued')
    await expect(form.getByRole('status')).toHaveText(
      chinese ? '邀请已加入投递队列。' : 'Invitation queued for delivery.',
    )
    await expect(email).toHaveValue('')
    const pending = page.getByRole('region', {
      name: chinese ? '待接受的邀请' : 'Pending invitations',
      exact: true,
    })
    await expect(
      pending.getByText(chinese ? '等待发送' : 'Waiting to send', { exact: true }),
    ).toBeVisible()
    await expect(pending.getByRole('heading', { level: 3 })).toHaveText(
      'invited-member@hourmere.invalid',
    )
    await expect(pending.getByRole('heading', { level: 3 })).toHaveAccessibleName(
      chinese
        ? '发给 invited-member@hourmere.invalid 的邀请'
        : 'Invitation to invited-member@hourmere.invalid',
    )
    await fits(page)

    const row = pending.getByRole('listitem').filter({ hasText: 'invited-member@hourmere.invalid' })
    const menu = await openRowMenu(row)
    await expect(
      menu.getByRole('menuitem', {
        name: chinese ? '重新发送邀请' : 'Resend invitation',
        exact: true,
      }),
    ).toBeDisabled()
    await fits(page)
    await page.keyboard.press('Escape')
    await expect(row).toContainText(chinese ? '秒后重试' : 'seconds.')
    const cancel = chinese ? '取消邀请' : 'Cancel invitation'
    await chooseRowAction(row, cancel)
    const keep = row.getByRole('button', {
      name: chinese ? '保留邀请' : 'Keep invitation',
      exact: true,
    })
    await expect(keep).toBeFocused()
    await fits(page)
    await page.keyboard.press('Escape')
    await expect(rowMenuTrigger(row)).toBeFocused()
    await chooseRowAction(row, cancel)
    await expect(keep).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(
      row.getByRole('button', {
        name: chinese ? '确认取消邀请' : 'Confirm cancellation',
        exact: true,
      }),
    ).toBeFocused()
    const canceled = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/v1/team/invitations/${invitation.id}/cancel`,
    )
    await page.keyboard.press('Enter')
    expect((await canceled).status()).toBe(200)
    await expect(row.getByText(chinese ? '已取消' : 'Cancelled', { exact: true })).toBeVisible()
    await expect(row).toContainText(chinese ? '无法使用' : 'can no longer be used')
    await fits(page)
  })
}
