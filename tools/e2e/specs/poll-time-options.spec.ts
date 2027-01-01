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

for (const locale of ['en-US', 'zh-CN'] as const)
  test(`poll result columns never break inside a date, a time or an offset ${locale}`, async ({
    page,
    app,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
    await openAuditPage(page, app, 'host-poll-results', { locale })
    const matrix = page.getByTestId('meeting-poll-matrix')
    const times = matrix.locator('thead time')
    await expect(times).toHaveCount(2)
    await expect(times.first()).toHaveText(
      locale === 'zh-CN'
        ? '2030年1月9日周三 09:00–09:30 GMT-5'
        : /^Wed, Jan 9, 2030 9:00\sAM\s–\s9:30\sAM GMT-5$/,
    )
    await expect(times.first().locator('span')).toHaveCount(3)
    for (const wide of [false, true]) {
      if (wide) await widenText(page)
      for (const width of [320, 390, 820, 1180]) {
        await page.setViewportSize({ width, height: 900 })
        const label = `${width}px${wide ? ' in wide text' : ''}`
        // The table scrolls, so there is never a reason to break a piece or to leave its cell.
        expect(
          await times.locator('span').evaluateAll((pieces) =>
            pieces.flatMap((piece) => {
              const range = document.createRange()
              range.selectNodeContents(piece)
              const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)))
              const cell = piece.closest('th')?.getBoundingClientRect()
              const box = range.getBoundingClientRect()
              return lines.size === 1 && cell && box.left >= cell.left && box.right <= cell.right
                ? []
                : [piece.textContent]
            }),
          ),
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
    await expect(matrix).toHaveAttribute('data-layout-scroll', 'horizontal')
    await matrix.focus()
    await expect(matrix).toBeFocused()
  })
