import { expect, test } from '../fixtures.ts'
import {
  expectCompactRows,
  mockHostBookings,
  mockTeamBookings,
  openInLocale,
} from '../record-rows.ts'

const LOCALES = ['en', 'zh-CN'] as const

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
})

for (const locale of LOCALES) {
  test(`bookings are compact rows with whole dates and times ${locale}`, async ({ page, app }) => {
    await app.authorizeTeamSession()
    await mockHostBookings(page)
    await mockTeamBookings(page, true)
    await openInLocale(page, app, '/app/bookings', locale)
    const list = page.locator('.row-list')
    await expect(list.locator('.row')).toHaveCount(8)
    await expectCompactRows(page, list, { 390: 140, 820: 112, 1180: 92 }, `bookings ${locale}`)

    await page.setViewportSize({ width: 820, height: 900 })
    await openInLocale(page, app, '/app/team/bookings?tab=all', locale)
    await page
      .getByRole('button', { name: /^(Select bookings to cancel|选择要取消的预约)$/ })
      .click()
    await expect(list.getByRole('checkbox')).toHaveCount(3)
    await expectCompactRows(page, list, { 390: 150, 820: 112, 1180: 92 }, `team bookings ${locale}`)
  })
}
