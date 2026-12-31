import { zoned } from '../../../apps/web/src/format.ts'
import { openAuditPage, settleAuditLayout } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'

test.use({ uiAudit: true })

for (const locale of ['en-US', 'zh-CN', 'en-GB'] as const) {
  test(`every booking date and time stays whole in its row ${locale}`, async ({ page, app }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await openAuditPage(page, app, 'bookings', { locale })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const row = page.locator('.booking-row').first()
    await expect(row.locator('time > span')).toHaveCount(2)
    const timeZone = 'America/New_York'
    const format = zoned(timeZone, locale)
    // Cover every weekday/month shape and two-digit days, including overnight ranges.
    // Use the product formatter against fixed synthetic instants, independent of run time.
    const samples = Array.from({ length: 366 }, (_, index) =>
      [
        { hour: 10, minute: 0, duration: 30 },
        { hour: 23, minute: 30, duration: 45 },
      ].map(({ hour, minute, duration }) => {
        const from = Temporal.PlainDate.from('2032-01-01')
          .add({ days: index })
          .toZonedDateTime({ timeZone, plainTime: { hour, minute } })
        const start = from.toInstant().toString()
        const end = from.add({ minutes: duration }).toInstant().toString()
        return [format.date(start), format.timeRange(start, end)]
      }),
    ).flat()
    for (const width of [320, 360, 390, 414, 600, 759, 760, 820, 1180]) {
      await page.setViewportSize({ width, height: 844 })
      await page.evaluate(settleAuditLayout)
      const failures = await row.evaluate((element, samples) => {
        const body = element.querySelector('.row-body') as HTMLElement
        const pieces = [...element.querySelectorAll<HTMLElement>('time > span')]
        const originals = pieces.map((piece) => piece.textContent)
        const failures: string[] = []
        // A user with unavailable web fonts must still see complete date/time pieces.
        for (const font of ['', 'Arial, sans-serif']) {
          body.style.fontFamily = font
          for (const sample of samples) {
            pieces.forEach((piece, index) => {
              piece.textContent = sample[index] ?? ''
            })
            const edge = body.getBoundingClientRect()
            const whole = pieces.every((piece) => {
              const range = document.createRange()
              range.selectNodeContents(piece)
              const text = range.getBoundingClientRect()
              // Inline ranges can round a fraction of a CSS pixel past the line box.
              return (
                range.getClientRects().length === 1 &&
                text.left >= edge.left - 0.5 &&
                text.right <= edge.right + 0.5
              )
            })
            const root = document.documentElement
            if (!whole || root.scrollWidth > root.clientWidth)
              failures.push(`${font} ${sample.join(' ')}`)
          }
        }
        body.style.removeProperty('font-family')
        pieces.forEach((piece, index) => {
          piece.textContent = originals[index] ?? ''
        })
        return failures
      }, samples)
      expect(failures, `${width}px`).toEqual([])
    }
  })
}
