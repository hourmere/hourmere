import { openAuditPage } from '../audit-pages.ts'
import { brokenDateTimes } from '../date-pieces.ts'
import { expect, test } from '../fixtures.ts'
import { ROW_WIDTHS } from '../record-rows.ts'
import { widenText } from '../wide-text.ts'

test.use({ uiAudit: true })

for (const locale of ['en-US', 'zh-CN'] as const)
  test(`poll times never break inside a date or a time ${locale}`, async ({
    page,
    app,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
    await openAuditPage(page, app, 'host-poll-create', { locale })
    // In New York the first is on one day and the second ends on the next.
    await page.route(/\/layout-audit\/slots\?/, (route) =>
      route.fulfill({
        json: {
          data: [
            { start: '2030-12-26T15:00:00Z', end: '2030-12-26T15:30:00Z' },
            { start: '2030-12-27T04:45:00Z', end: '2030-12-27T05:15:00Z' },
          ],
        },
      }),
    )
    await page.locator('#poll-create-date').fill('2030-12-26')
    const options = page.locator('#poll-create-candidates label')
    await expect(options).toHaveCount(2)
    const zh = locale === 'zh-CN'
    await expect(options.first()).toHaveText(
      zh
        ? '2030年12月26日周四 10:00–10:30 GMT-5'
        : /^Thu, Dec 26, 2030 10:00\sAM\s–\s10:30\sAM GMT-5$/,
    )
    await expect(options.last()).toHaveText(
      zh
        ? '2030年12月26日周四 23:45 – 2030年12月27日周五 00:15 GMT-5'
        : /^Thu, Dec 26, 2030 11:45\sPM – Fri, Dec 27, 2030 12:15\sAM GMT-5$/,
    )
    for (const option of await options.all()) await option.locator('input').check()
    for (const wide of [false, true]) {
      if (wide) await widenText(page)
      for (const width of ROW_WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        const label = `${width}px${wide ? ' in wide text' : ''}`
        // The options and, below them, the times picked so far.
        expect(
          await page.locator('main').evaluate(brokenDateTimes, '.date-time > span'),
          label,
        ).toEqual([])
        expect(
          await page.evaluate(() => {
            const root = document.documentElement
            return root.scrollWidth - root.clientWidth
          }),
          label,
        ).toBeLessThanOrEqual(0)
      }
    }
  })
