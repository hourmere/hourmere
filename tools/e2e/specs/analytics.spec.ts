import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { BookingActivity } from '../../../packages/scheduling/src/analytics.ts'
import { scanA11y } from '../a11y.ts'
import { analyticsRange } from '../analytics-data.ts'
import { settleAuditLayout } from '../audit-pages.ts'
import type { FixtureApp } from '../fixtures.ts'
import { expect, fillInvitee, pickSlot, test } from '../fixtures.ts'

test('booking activity charts real personal actions and enforces current team permissions', async ({
  page,
  app,
}, testInfo) => {
  const slots = page.waitForResponse(
    (response) => response.url().includes('/slots') && response.status() === 200,
  )
  await page.goto(app.url + app.personalPath)
  await slots
  await pickSlot(page, page)
  await fillInvitee(page)
  const creating = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/bookings'),
  )
  await page.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(page.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
  const original = await creating
  const idempotencyKey = original.headers()['idempotency-key']
  expect(Boolean(idempotencyKey)).toBe(true)
  const replay = await page.request.post(original.url(), {
    headers: { 'idempotency-key': idempotencyKey ?? '' },
    data: original.postDataJSON(),
  })
  expect(replay.status()).toBe(200)
  expect((await replay.json()).manageToken === null).toBe(true)
  expect(await app.rows()).toHaveLength(1)
  await app.authorizeHost()
  const mobile = testInfo.project.name === 'mobile'
  if (mobile) await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(`${app.url}/app/analytics`)
  const chartHeading = page.getByRole('heading', { name: 'Booking actions over time' })
  const plots = page.locator('.analytics-chart svg')
  const table = page.getByRole('table', { name: 'Daily booking activity' })
  await expect(chartHeading).toBeVisible()
  await expect(plots).toHaveCount(3)
  await expect(table).toBeVisible()
  await expect(page.locator('dl.metric-cards dd').first()).toHaveText('1')
  if (mobile) {
    expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(320)
    const bounds = await plots.evaluateAll((elements) =>
      elements.map((element) => {
        const { left, right, width, height } = element.getBoundingClientRect()
        return { left, right, width, height }
      }),
    )
    expect(bounds).toHaveLength(3)
    for (const { left, right, width, height } of bounds) {
      expect(left).toBeGreaterThanOrEqual(0)
      expect(right).toBeLessThanOrEqual(320)
      expect(width).toBeGreaterThan(0)
      expect(height).toBeGreaterThan(0)
    }
  }
  const today = Temporal.Now.plainDateISO('UTC').toString()
  const todayLabel = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${today}T00:00:00Z`))
  await page.getByLabel('Start date').fill(today)
  await page.getByLabel('End date').fill(today)
  await page.getByRole('button', { name: 'Update report' }).click()
  await expect(table.getByRole('rowheader')).toHaveCount(1)
  await expect(table.getByRole('rowheader', { name: todayLabel, exact: true })).toBeVisible()
  await expect(table.getByRole('cell')).toHaveText(['1', '0', '0', '0'])
  await expect(page.locator('dl.metric-cards dd').first()).toHaveText('1')
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true)
  await app.authorizeHost('member')
  await page.reload()
  await expect(page.getByText(/Your current team role does not permit this report/)).toBeVisible()
  await expect(table).toHaveCount(0)
  await expect(chartHeading).toHaveCount(0)
  await expect(plots).toHaveCount(0)
  await app.authorizeHost('owner')
  await page.reload()
  await expect(page.getByText('No booking activity was recorded in this range.')).toBeVisible()
  await expect(page.locator('dl.metric-cards dd').first()).toHaveText('0')
  await expect(plots).toHaveCount(0)
})

async function openSeededReport(page: Page, app: FixtureApp, locale: string) {
  await page
    .context()
    .addCookies([{ name: 'hourmere-language', value: locale, url: app.url, sameSite: 'Lax' }])
  await page.goto(`${app.url}/app/analytics`)
  await page.locator('#startDate').fill(analyticsRange.startDate)
  await page.locator('#endDate').fill(analyticsRange.endDate)
  const timeZone = page.locator('#timeZone')
  await timeZone.fill(analyticsRange.timeZone)
  await timeZone.press('Enter')
  const loaded = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return (
      url.origin === app.url &&
      url.pathname === '/api/v1/analytics/bookings' &&
      url.searchParams.get('startDate') === analyticsRange.startDate &&
      url.searchParams.get('endDate') === analyticsRange.endDate &&
      url.searchParams.get('timeZone') === analyticsRange.timeZone
    )
  })
  await page.locator('.analytics-filters button[type="submit"]').click()
  const response = await loaded
  expect(response.status()).toBe(200)
  const report: BookingActivity = await response.json()
  expect(report).toMatchObject({
    ...analyticsRange,
    totals: { created: 222, rescheduled: 49, cancelled: 38, noShows: 0 },
  })
  expect(report.data).toHaveLength(90)
  const zeroDays = report.data.filter((day) => !day.created && !day.rescheduled && !day.cancelled)
  expect(zeroDays).toHaveLength(64)
  expect(Math.max(...report.data.map((day) => day.created))).toBe(14)
  expect(
    report.data.filter((day) => day.date >= '2026-03-28' && day.date <= '2026-03-30'),
  ).toMatchObject([
    { date: '2026-03-28', created: 1 },
    { date: '2026-03-29', created: 2 },
    { date: '2026-03-30', created: 1 },
  ])
  await expect(page.getByRole('table')).toHaveCount(1)
  await expect(page.getByRole('rowheader')).toHaveCount(90)
  await expect(page.getByRole('application')).toHaveCount(3)
  return { totals: report.totals, days: report.data.length, zeroDays: zeroDays.length }
}

async function dayPosition(plot: Locator, date: string) {
  const day = Temporal.PlainDate.from(analyticsRange.startDate).until(date).days
  const bounds = await plot.boundingBox()
  expect(bounds).not.toBeNull()
  if (!bounds) throw new Error('The booking activity plot has no visible bounds')
  return { x: ((day + 0.5) * bounds.width) / 90, y: bounds.height / 2 }
}

test('seeded analytics supports chart exploration and passes axe at 320, 768 and 1280px', async ({
  page,
  app,
}, testInfo) => {
  await app.seedAnalyticsHistory()
  await app.auditSignIn(true)

  const mobile = testInfo.project.name === 'mobile'
  const viewports = mobile
    ? [
        { width: 320, locale: 'de', dateLocale: 'de-DE' },
        { width: 320, locale: 'fr', dateLocale: 'fr-FR' },
      ]
    : [
        { width: 768, locale: 'en', dateLocale: 'en-US' },
        { width: 1280, locale: 'en', dateLocale: 'en-US' },
      ]
  for (const { width, locale, dateLocale } of viewports) {
    await test.step(`${width}px in ${locale}`, async () => {
      await page.setViewportSize({ width, height: mobile ? 720 : 1000 })
      const activity = await openSeededReport(page, app, locale)
      const charts = page.locator('.analytics-charts')
      const chart = charts.locator('.analytics-chart').first()
      const plot = chart.getByRole('application')
      const status = chart.getByRole('status')
      const tooltip = chart.locator('.analytics-chart-tooltip')
      const indicator = chart.locator('.analytics-chart-indicator')
      await expect(plot).toBeVisible()
      await expect(status).toHaveText('')
      await expect(page.locator('.analytics-page')).toHaveAttribute('lang', locale)
      const date = new Intl.DateTimeFormat(dateLocale, { dateStyle: 'full', timeZone: 'UTC' })
      const dayLabel = (day: string) => date.format(new Date(`${day}T00:00:00Z`))
      const range = new Intl.DateTimeFormat(dateLocale, { dateStyle: 'medium', timeZone: 'UTC' })
      await expect(page.locator('.analytics-summary h2')).toHaveText(
        range.formatRange(new Date(analyticsRange.startDate), new Date(analyticsRange.endDate)),
      )

      if (!mobile) {
        const submit = page.getByRole('button', { name: 'Update report' })
        const tableLink = page.getByRole('link', { name: 'View daily booking activity table' })
        await submit.focus()
        await page.keyboard.press('Tab')
        await expect(page.locator('.analytics-summary summary')).toBeFocused()
        await expect(chart.locator('.analytics-chart-instructions')).toHaveCount(0)
        await page.keyboard.press('Tab')
        await expect(plot).toBeFocused()
        await expect(chart.locator('.analytics-chart-instructions')).toBeVisible()
        await expect(plot).toHaveAccessibleName('Bookings created')
        await expect(plot).toHaveAccessibleDescription(/Feb 1.*May 1.*Total 222.*Peak:.*14/)
        await expect(status).toContainText('Sunday, February 1, 2026')
        await page.keyboard.press('Tab')
        await expect(charts.getByRole('application', { name: 'Reschedules' })).toBeFocused()
        await page.keyboard.press('Shift+Tab')
        await expect(plot).toBeFocused()
        await page.keyboard.press('ArrowRight')
        await expect(status).toContainText('Monday, February 2, 2026. Bookings created: 0.')
        await expect(indicator).toBeVisible()
        await page.keyboard.press('End')
        await expect(status).toContainText('Friday, May 1, 2026. Bookings created: 2.')
        await page.keyboard.press('Home')
        await expect(status).toContainText('Sunday, February 1, 2026')
        await page.keyboard.press('Escape')
        await expect(tableLink).toBeFocused()
        await expect(tooltip).toHaveCount(0)
        await page.keyboard.press('Enter')
        const table = page.getByRole('table', { name: 'Daily booking activity' })
        await expect(table).toBeInViewport()
        await expect(table).toBeFocused()
        await page.keyboard.press('Shift+Tab')
        await expect(tableLink).toBeFocused()
      }

      const position = await dayPosition(plot, '2026-03-29')
      if (mobile) await plot.tap({ position })
      else await plot.hover({ position })
      await expect(tooltip).toBeVisible()
      await expect(tooltip).toContainText(dayLabel('2026-03-29'))
      await expect(indicator).toBeVisible()
      await expect(status).toHaveText('')
      await page.evaluate(settleAuditLayout)
      expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(width)
      // Name what widens the page, so a failure on another machine's fonts can be read. Hide
      // one subtree at a time and descend into the one whose absence makes the page fit.
      const beyond = await page.evaluate(() => {
        const root = document.documentElement
        const fits = () => root.scrollWidth <= root.clientWidth
        if (fits()) return []
        const path: string[] = []
        let node: Element = document.body
        for (;;) {
          let culprit: HTMLElement | undefined
          // Later siblings first: the page content follows the sidebar.
          for (const child of [...node.children].reverse()) {
            if (!(child instanceof HTMLElement || child instanceof SVGElement)) continue
            const element = child as HTMLElement
            const shown = element.style.display
            element.style.display = 'none'
            const fixed = fits()
            element.style.display = shown
            if (fixed) {
              culprit = element
              break
            }
          }
          if (!culprit) break
          const { left, right } = culprit.getBoundingClientRect()
          const style = getComputedStyle(culprit)
          path.push(
            `${culprit.tagName.toLowerCase()}.${String(culprit.getAttribute('class') ?? '').slice(0, 48)} ${left.toFixed(1)}..${right.toFixed(1)} scroll ${culprit.scrollWidth}/${culprit.clientWidth} ${style.position} ${style.overflowX}`,
          )
          node = culprit
        }
        return path
      })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${width}px: ${beyond.join(' > ') || 'no single subtree accounts for it'}`,
      ).toBe(width)
      const tooltipBounds = await tooltip.evaluate((node) => ({
        left: node.getBoundingClientRect().left,
        right: node.getBoundingClientRect().right,
        fits: node.scrollWidth <= node.clientWidth + 1,
      }))
      expect(tooltipBounds.left).toBeGreaterThanOrEqual(0)
      expect(tooltipBounds.right).toBeLessThanOrEqual(width)
      expect(tooltipBounds.fits).toBe(true)

      const scan = await scanA11y(page)
      expect(scan.passes).toBeGreaterThan(0)
      expect(
        scan.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical'),
      ).toEqual([])

      // Local review evidence contains only synthetic aggregate data. CI retains no browser artifacts.
      const outputDir = process.env.HOURMERE_ANALYTICS_ACCEPTANCE_DIR
      if (outputDir) {
        await mkdir(outputDir, { recursive: true })
        const artifact = join(outputDir, `analytics-${width}-${locale}`)
        await charts.screenshot({ path: `${artifact}.png`, animations: 'disabled', caret: 'hide' })
        await writeFile(
          `${artifact}.axe.json`,
          `${JSON.stringify({ activity, ...scan }, null, 2)}\n`,
        )
      }

      if (mobile) await plot.tap({ position })
      else await page.locator('.analytics-summary h2').hover()
      await expect(tooltip).toHaveCount(0)
    })
  }
})
