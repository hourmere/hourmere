import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { scanA11y } from '../a11y.ts'
import { openAdminNavigation } from '../admin-menu.ts'
import { settleAuditLayout } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { measureLayout } from '../layout.ts'
import { openRowMenu } from '../row-menu.ts'

for (const language of ['en', 'zh-CN'] as const) {
  test(`member readiness supports configuration and keyboard navigation in ${language}`, async ({
    page,
    app,
  }, testInfo) => {
    test.setTimeout(90_000)
    await app.auditSignIn(true, language, 'team')
    await page.setViewportSize({
      width: testInfo.project.name === 'mobile' ? 320 : 1280,
      height: 1000,
    })
    let summaryRequests = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/member-readiness')) summaryRequests++
    })
    const response = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/member-readiness'),
    )
    await page.goto(`${app.url}/app/team/members`)
    const summary = await response
    expect(summary.status()).toBe(200)
    const data = (await summary.json()) as components['schemas']['MemberReadinessPage']
    expect(data.members.length).toBeGreaterThan(1)
    const members = page.getByRole('region', { name: /^(Team members|团队成员)$/ })
    const rows = members.locator(':scope > .row-list > .row')
    const own = rows.filter({ hasText: 'Fixture Host' })
    const peer = rows.filter({ hasText: 'Second Required Host' })
    await expect(own.getByText(/^(Can accept bookings|可以接受预约)$/)).toBeVisible()
    await expect(peer.getByRole('link')).toHaveCount(0)
    const hostedEvents = (await openRowMenu(peer)).getByRole('menuitem', {
      name: /^(View hosted team events|查看主持的团队活动)$/,
    })
    await expect(hostedEvents).toHaveAttribute(
      'href',
      /^\/app\/event-types\?hostUserId=[0-9a-f-]{36}$/,
    )
    await page.keyboard.press('Escape')
    await expect(own).toContainText(/every team you belong to|所有团队共用/)
    expect(summaryRequests).toBe(1)
    await page.evaluate(settleAuditLayout)
    const viewport = page.viewportSize()
    if (!viewport) throw new Error('Expected the member readiness viewport')
    expect(await page.evaluate(measureLayout, viewport)).toEqual([])
    const accessibility = await scanA11y(page)
    expect(
      accessibility.violations.filter((item) =>
        ['serious', 'critical'].includes(item.impact ?? ''),
      ),
    ).toEqual([])
    // A narrow row offers its setup links in the menu, where the arrow keys move between them.
    const narrow = testInfo.project.name === 'mobile'
    if (narrow) await openRowMenu(own)
    const setup = (name: RegExp) => own.getByRole(narrow ? 'menuitem' : 'link', { name })
    const next = narrow ? 'ArrowDown' : 'Tab'
    const schedule = setup(/^(Configure default schedule|配置默认时间表)$/)
    await schedule.focus()
    await expect(schedule).toBeFocused()
    await page.keyboard.press(next)
    await expect(setup(/^(Configure calendars|配置日历)$/)).toBeFocused()
    await page.keyboard.press(next)
    await expect(setup(/^(Review conference accounts|检查会议账户)$/)).toBeFocused()
    await schedule.press('Enter')
    await page.getByRole('link', { name: /^(New schedule|新日程)$/ }).click()
    const privateName = 'Synthetic personal default schedule'
    await page.getByRole('textbox', { name: /^(Name|名称)$/ }).fill(privateName)
    await page.getByRole('button', { name: /^(Create schedule|创建日程)$/ }).click()
    await expect(page.getByRole('heading', { name: new RegExp(privateName) })).toBeVisible()
    await page
      .getByRole('checkbox', { name: /^(Make this my default schedule|设为我的默认日程)$/ })
      .check()
    const savedDefault = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' && response.url().endsWith('/availability'),
    )
    await page.getByRole('button', { name: /^(Save changes|保存更改)$/ }).click()
    const savedAvailability = await savedDefault
    expect(savedAvailability.status()).toBe(200)
    expect((await savedAvailability.json()).schedule.isDefault).toBe(true)
    await expect(
      page.getByRole('checkbox', { name: /^(Make this my default schedule|设为我的默认日程)$/ }),
    ).toHaveCount(0)
    const returned = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/member-readiness'),
    )
    await openAdminNavigation(page)
    await page.getByRole('link', { name: /^(Team members|团队成员)$/ }).click()
    expect((await returned).status()).toBe(200)
    await expect(own.getByText(/^(Can accept bookings|可以接受预约)$/)).toBeVisible()
    await expect(members).not.toContainText(privateName)
    expect(summaryRequests).toBe(2)
    await openRowMenu(peer)
    await hostedEvents.press('Enter')
    await expect(page).toHaveURL(/\/app\/event-types\?hostUserId=[0-9a-f-]{36}$/)
    await expect(
      page.getByText(
        /Showing team events with this member as a host or pool candidate\.|当前显示该成员主持或参与候选池的团队活动。/,
      ),
    ).toBeVisible()
  })
}
