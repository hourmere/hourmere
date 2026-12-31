import { expect, test } from '../fixtures.ts'
import {
  expectCompactRows,
  mockApiKeys,
  mockHostBookings,
  mockTeamBookings,
  openInLocale,
  ROW_WIDTHS,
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

  test(`API keys are compact rows, also while one is being revoked ${locale}`, async ({
    page,
    app,
  }) => {
    await app.authorizeTeamSession()
    await mockApiKeys(page)
    await openInLocale(page, app, '/app/api-keys', locale)
    const list = page.locator('.row-list')
    await expect(list.locator('.row')).toHaveCount(3)
    await expectCompactRows(page, list, { 390: 270, 820: 160, 1180: 120 }, `API keys ${locale}`)

    await openInLocale(page, app, '/app/api-keys', locale)
    await list.getByRole('button', { name: /^(Revoke|撤销) Claude Desktop$/ }).click()
    const confirm = list.getByRole('group')
    for (const width of ROW_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const [row, group] = [
        await list.locator('.row').first().boundingBox(),
        await confirm.boundingBox(),
      ]
      if (!row || !group) throw new Error('The question is not drawn')
      // The question has the width of the row instead of a corner of it.
      expect(group.width, `${width}px`).toBeGreaterThan(row.width - 60)
      expect(group.x + group.width, `${width}px`).toBeLessThanOrEqual(row.x + row.width)
    }
  })
}
