import type { Page } from '@playwright/test'
import { scanA11y } from '../a11y.ts'
import { type DeletionFixture, expect, test } from '../deletion-fixtures.ts'
import { fillPrivate } from '../keycloak/browser.ts'
import { measureLayout } from '../layout.ts'
import { openRowMenu } from '../row-menu.ts'

const labels = {
  en: {
    account: 'Delete account',
    team: 'Delete team',
    accountStatus: 'Account deletion status',
    teamStatus: 'Team deletion status',
    transfer: 'Transfer ownership',
    accepted: 'A transfer only counts once the recipient accepts.',
    irreversible: /deletion is irreversible/,
    backups: 'Backup copies expire within a further 30 days.',
    accountEffect: /Future meetings that still require you will be cancelled/,
    teamEffect: /Future team meetings will be cancelled/,
    export: 'Export bookings as CSV',
    download: 'Download CSV',
    slug: 'Confirm team address',
    send: 'Send verification email',
    link: 'Email verification link',
    verify: 'Verify email link',
    confirmTeam: 'Confirm team deletion',
    sendAccount: 'Send confirmation code',
    confirmAccount: 'Confirm account deletion',
    sendRecovery: 'Send recovery code',
    check: 'Check status',
    cancelTeam: 'Cancel team deletion',
    cancelAccount: 'Cancel account deletion',
    teamPending: 'Team deletion pending',
    accountPending: 'Account deletion pending',
    teamCancelled: 'Team deletion cancelled',
    accountCancelled: 'Account deletion cancelled',
  },
  'zh-CN': {
    account: '删除账户',
    team: '删除团队',
    accountStatus: '账户删除状态',
    teamStatus: '团队删除状态',
    transfer: '转让所有权',
    accepted: '转让须由接收人接受后才生效。',
    irreversible: /删除不可撤销/,
    backups: '备份最多再保留 30 天。',
    accountEffect: /仍需你主持的未来会议将取消/,
    teamEffect: /未来的团队会议将取消/,
    export: '将预约导出为 CSV',
    download: '下载 CSV',
    slug: '确认团队地址',
    send: '发送验证邮件',
    link: '邮箱验证链接',
    verify: '验证邮箱链接',
    confirmTeam: '确认删除团队',
    sendAccount: '发送确认码',
    confirmAccount: '确认删除账户',
    sendRecovery: '发送恢复码',
    check: '查询状态',
    cancelTeam: '取消团队删除',
    cancelAccount: '取消账户删除',
    teamPending: '团队正在等待删除',
    accountPending: '账户正在等待删除',
    teamCancelled: '团队删除已取消',
    accountCancelled: '账户删除已取消',
  },
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true })
const banner = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text })

async function audit(page: Page) {
  const findings = await page.evaluate(measureLayout, page.viewportSize() ?? undefined)
  expect(
    findings.filter((f) =>
      ['document-overflow', 'element-overflow', 'scan-error'].includes(f.code),
    ),
  ).toEqual([])
  const scan = await scanA11y(page)
  expect(scan.passes).toBeGreaterThan(0)
  expect(scan.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  )
}

async function preview(page: Page, fixture: DeletionFixture, scope: 'account' | 'team') {
  const text = labels[fixture.language]
  await expect(page.getByText(text.irreversible)).toBeVisible()
  await expect(page.getByText(text.backups)).toBeVisible()
  await expect(
    page.getByText(scope === 'account' ? text.accountEffect : text.teamEffect),
  ).toBeVisible()
  await expect(page.getByText(text.export, { exact: true })).toBeVisible()
  const times = page.locator('time[datetime$="Z"]')
  await expect(times).toHaveCount(2)
  for (const time of await times.all()) await expect(time).toContainText('UTC')
  await audit(page)
}

async function proveTeam(page: Page, fixture: DeletionFixture, approve: string) {
  const text = labels[fixture.language]
  const action = button(page, approve)
  await expect(action).toBeDisabled()
  await button(page, text.send).press('Enter')
  const input = page.getByLabel(text.link, { exact: true })
  await expect(input).toBeFocused()
  await fixture.pasteProof(input, 'team')
  await page.keyboard.press('Tab')
  await expect(button(page, text.verify)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(action).toBeFocused()
  return action
}

async function requestDeletion(
  page: Page,
  scope: 'team' | 'account',
  name: string,
  pending: string,
) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === `/api/v1/${scope}/deletion` &&
        r.request().method() === 'POST',
    ),
    button(page, name).press('Enter'),
  ])
  expect(response.status()).toBe(200)
  const { receipt, requestedAt, cancelBefore, purgeBefore } = await response.json()
  expect(Date.parse(cancelBefore) - Date.parse(requestedAt)).toBe(672 * 3_600_000)
  expect(Date.parse(purgeBefore) - Date.parse(requestedAt)).toBe(720 * 3_600_000)
  await expect(page.locator('#deletion-receipt')).toBeVisible()
  expect(new URL(page.url()).pathname === `/app/deletion/${scope}`).toBe(true)
  await expect(banner(page, pending)).toBeVisible()
  for (const date of [cancelBefore, purgeBefore])
    await expect(page.locator(`time[datetime="${date}"]`)).toBeVisible()
  // Receipts confer status access. Never include their values in failure diagnostics.
  expect((await page.locator('[data-deletion-receipt]').textContent())?.trim() === receipt).toBe(
    true,
  )
  expect(page.url().includes(receipt)).toBe(false)
  await audit(page)
  return {
    receipt: receipt as string,
    cancelBefore: cancelBefore as string,
    purgeBefore: purgeBefore as string,
  }
}

async function checkStatus(page: Page, receipt: string, fixture: DeletionFixture, pending: string) {
  await fillPrivate(page.locator('#deletion-receipt'), receipt)
  await button(page, labels[fixture.language].check).press('Enter')
  await expect(banner(page, pending)).toBeVisible()
  expect(page.url().includes(receipt)).toBe(false)
}

for (const deployment of ['cloud', 'self-hosted'] as const) {
  test.describe(deployment, () => {
    test.use({ deployment })
    test('a sole owner requests team then account deletion and recovers each separately', async ({
      page,
      deletion,
    }) => {
      const text = labels[deletion.language]
      const settings = `${deletion.url}/app/settings`
      await page.setViewportSize({ width: 320, height: 900 })
      const colorScheme = deployment === 'cloud' ? 'dark' : 'light'
      await page.emulateMedia({ colorScheme })
      await deletion.signIn('owner')
      await page.goto(settings)
      await expect(link(page, text.team)).toBeVisible()
      await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
      await link(page, text.account).press('Enter')
      await expect(page.getByText(text.accepted)).toBeVisible()
      await expect(link(page, text.transfer)).toHaveAttribute(
        'href',
        '/app/team/members#team-members',
      )
      await expect(button(page, text.sendAccount)).toHaveCount(0)
      await audit(page)
      await page
        .getByRole('button', {
          name: /^(Switch to your personal space to export your own bookings\.|切换到个人空间即可导出自己的预约。)$/,
        })
        .press('Enter')
      await expect(page.getByText(text.export, { exact: true })).toBeVisible()
      await expect(link(page, text.team)).toHaveCount(0)
      await page
        .getByRole('button', { name: /^(Open team|打开团队)\s*deletion-team$/ })
        .press('Enter')
      await link(page, text.transfer).press('Enter')
      const admin = page
        .getByRole('region', { name: /^(Team members|团队成员)$/ })
        .getByRole('listitem')
        .filter({ hasText: 'Deletion Admin' })
      // The offer joins the row's menu once the current transfer status is known.
      await expect(
        page.getByRole('button', { name: /^(Refresh transfer status|刷新转移状态)$/ }),
      ).toBeEnabled()
      const actions = await openRowMenu(admin)
      await expect(
        actions.getByRole('menuitem', {
          name: /^(Offer ownership to Deletion Admin|向\s*Deletion Admin\s*发出所有权转移提议)$/,
        }),
      ).toBeEnabled()
      await page.goBack()
      await expect(page.getByText(text.accepted)).toBeVisible()
      await link(page, text.team).press('Enter')
      await preview(page, deletion, 'team')
      const impact = page.locator('dl').filter({ hasText: /Affected members|受影响的成员/ })
      await expect(impact.locator('dd')).toHaveText(['2', '0', '0'])
      const slug = page.locator('#deletion-slug')
      await slug.fill(deletion.slug.toUpperCase())
      await expect(button(page, text.slug)).toBeDisabled()
      await slug.fill(deletion.slug)
      await button(page, text.slug).press('Enter')
      await proveTeam(page, deletion, text.confirmTeam)
      expect(await deletion.states()).toEqual([])
      const team = await requestDeletion(page, 'team', text.confirmTeam, text.teamPending)
      await deletion.checkNotices(team, 1)
      await page.goto(settings)
      await expect(link(page, text.account)).toBeVisible()
      await expect(link(page, text.team)).toHaveCount(0)
      await link(page, text.account).press('Enter')
      await preview(page, deletion, 'account')
      await page.getByText(text.export, { exact: true }).press('Enter')
      const dates = page.locator('.booking-export input[type="datetime-local"]')
      await dates.first().fill('2030-01-01T00:00')
      await dates.last().fill('2030-02-01T00:00')
      const [csv] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/bookings/export.csv'),
        button(page, text.download).press('Enter'),
      ])
      expect(csv.status()).toBe(200)
      await button(page, text.sendAccount).press('Enter')
      await expect(page.locator('#deletion-code')).toBeFocused()
      await deletion.pasteProof(page.locator('#deletion-code'), 'account')
      expect(await deletion.states()).toEqual(['organization:pending'])
      const account = await requestDeletion(
        page,
        'account',
        text.confirmAccount,
        text.accountPending,
      )
      expect(await deletion.states()).toEqual(['account:pending', 'organization:pending'])
      await page.goto(`${deletion.url}/sign-in`)
      await link(page, text.accountStatus).press('Enter')
      await checkStatus(page, account.receipt, deletion, text.accountPending)
      await page.locator('#deletion-email').fill(deletion.ownerEmail)
      await button(page, text.sendRecovery).press('Enter')
      await expect(page.locator('#deletion-code')).toBeFocused()
      await deletion.pasteProof(page.locator('#deletion-code'), 'account')
      await button(page, text.cancelAccount).press('Enter')
      await expect(banner(page, text.accountCancelled)).toBeVisible()
      expect(await deletion.states()).toEqual(['account:cancelled', 'organization:pending'])
      await deletion.signIn('owner', true)
      await page.goto(settings)
      await link(page, text.teamStatus).press('Enter')
      await checkStatus(page, team.receipt, deletion, text.teamPending)
      await button(page, text.cancelTeam).press('Enter')
      const cancel = await proveTeam(page, deletion, text.cancelTeam)
      await cancel.press('Enter')
      await expect(banner(page, text.teamCancelled)).toBeVisible()
      expect(await deletion.states()).toEqual(['account:cancelled', 'organization:cancelled'])
      await deletion.checkNotices(team, 2)
    })
  })
}

test('an admin can manage their own account but cannot initiate team deletion', async ({
  page,
  deletion,
}) => {
  const text = labels[deletion.language]
  await deletion.signIn('admin')
  await page.goto(`${deletion.url}/app/settings`)
  await expect(link(page, text.account)).toBeVisible()
  await expect(link(page, text.team)).toHaveCount(0)
  await page.goto(`${deletion.url}/app/settings/delete-team`)
  await expect(page.getByRole('heading', { name: /^(Page not found|找不到页面)$/ })).toBeVisible()
  await expect(page.locator('#deletion-slug')).toHaveCount(0)
  await expect(button(page, text.confirmTeam)).toHaveCount(0)
  expect(await deletion.states()).toEqual([])
})

test.describe('default configuration', () => {
  test.use({ deletionEnabled: false })
  test('deletion and recovery entry points are hidden', async ({ page, deletion }) => {
    await deletion.signIn('owner')
    await page.goto(`${deletion.url}/app/settings`)
    await expect(page.getByRole('region', { name: /^(Account|账号)$/ })).toBeVisible()
    await expect(page.locator('a[href*="/delete-"],a[href*="/deletion/"]')).toHaveCount(0)
    await page.goto(`${deletion.url}/app/team/members`)
    await expect(page.getByRole('region', { name: /^(Team members|团队成员)$/ })).toBeVisible()
    await expect(page.locator('a[href*="/delete-"],a[href*="/deletion/"]')).toHaveCount(0)
    await page.context().clearCookies()
    await page.goto(`${deletion.url}/sign-in`)
    await expect(page.locator('input[type=email]')).toBeVisible()
    await expect(page.locator('a[href*="/deletion/"]')).toHaveCount(0)
  })
})
