import type { FrameLocator, Page } from '@playwright/test'
import { expect, test } from '../fixtures.ts'

type Scope = Page | FrameLocator

async function openDay(scope: Scope) {
  const grid = scope.locator('.calendar-grid')
  await expect(grid).toHaveAttribute('aria-busy', 'false')
  // A future month always offers a full day of times.
  await scope.getByRole('button', { name: 'Next month', exact: true }).click()
  await expect(grid).toHaveAttribute('aria-busy', 'false')
  await scope.locator('button.day-available').first().click()
  await expect(scope.locator('.slots button').first()).toBeVisible()
}

/** Measured inside the page or frame, so an embed is judged by its own width. */
function measure(scope: Scope) {
  return scope.locator('.booking-layout').evaluate((layout) => {
    const box = (selector: string) => {
      const element = layout.querySelector(selector)
      if (!element) throw new Error(`Missing ${selector}`)
      const { left, right, top, bottom, width } = element.getBoundingClientRect()
      return { left, right, top, bottom, width }
    }
    const slots = [...layout.querySelectorAll('.slots button')].map((button) => {
      const range = document.createRange()
      range.selectNodeContents(button)
      const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)))
      return { left: Math.round(button.getBoundingClientRect().left), lines: lines.size }
    })
    const root = document.documentElement
    return {
      info: box('.event-info'),
      main: box('.booking-main'),
      calendar: box('.picker-calendar'),
      times: box('.picker-slots'),
      dayWidth: box('.day').width,
      slotColumns: new Set(slots.map(({ left }) => left)).size,
      wrappedSlots: slots.filter(({ lines }) => lines > 1).length,
      fits: root.scrollWidth <= root.clientWidth,
    }
  })
}

function expectLayout(
  found: Awaited<ReturnType<typeof measure>>,
  layout: 'columns' | 'beside' | 'stacked',
  slotColumns: number,
  label: string,
) {
  expect(found.fits, `${label}: no horizontal scroll`).toBe(true)
  expect(found.times.right, `${label}: times stay inside the card`).toBeLessThanOrEqual(
    found.main.right,
  )
  expect(found.wrappedSlots, `${label}: every time stays on one line`).toBe(0)
  expect(found.slotColumns, `${label}: time columns`).toBe(slotColumns)
  if (layout === 'columns')
    expect(found.info.right, `${label}: event beside the calendar`).toBeLessThanOrEqual(
      found.calendar.left,
    )
  else
    expect(found.info.bottom, `${label}: event above the calendar`).toBeLessThanOrEqual(
      found.calendar.top,
    )
  if (layout === 'stacked') {
    expect(found.times.top, `${label}: times below the calendar`).toBeGreaterThanOrEqual(
      found.calendar.bottom,
    )
  } else {
    expect(found.times.left, `${label}: times beside the calendar`).toBeGreaterThanOrEqual(
      found.calendar.right,
    )
    expect(found.dayWidth, `${label}: 44px calendar cells less their spacing`).toBeGreaterThan(41)
  }
}

const widths = [
  [320, 'stacked', 3],
  [390, 'stacked', 3],
  [600, 'beside', 2],
  [820, 'columns', 2],
  [1180, 'columns', 2],
] as const

test('the booking page uses its width for the event, calendar and times', async ({ page, app }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, layout, slotColumns] of widths) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(app.url + app.personalPath)
    const prompt = page.locator('.slots-placeholder')
    await expect(prompt).toHaveText('Pick a day to see its times.')
    const offset = await prompt.evaluate((element) => {
      const column = element.closest('.picker-slots')?.getBoundingClientRect()
      const text = element.getBoundingClientRect()
      return column ? Math.abs((column.left + column.right - text.left - text.right) / 2) : NaN
    })
    expect(offset, `${width}px: prompt centred in its column`).toBeLessThanOrEqual(1)

    const time = await page.locator('.visitor-time-display summary').boundingBox()
    const language = await page.locator('.public-language-trigger').boundingBox()
    expect(time && language).toBeTruthy()
    if (time && language) {
      expect(Math.abs(time.y - language.y), `${width}px: header controls on one row`).toBeLessThan(
        1,
      )
      expect(Math.abs(time.height - language.height)).toBeLessThan(1)
      expect(time.x + time.width).toBeLessThanOrEqual(language.x)
    }

    await openDay(page)
    expectLayout(await measure(page), layout, slotColumns, `${width}px page`)
  }
})

test('text at 200% returns to the stacked layout and keeps day numbers whole', async ({
  page,
  app,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const width of [390, 820]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(app.url + app.personalPath)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await openDay(page)
    const found = await measure(page)
    expect(found.fits, `${width}px: no horizontal scroll`).toBe(true)
    expect(found.wrappedSlots, `${width}px: every time stays on one line`).toBe(0)
    expect(found.times.top, `${width}px: times below the calendar`).toBeGreaterThanOrEqual(
      found.calendar.bottom,
    )
    const split = await page.locator('.calendar-grid .day').evaluateAll(
      (days) =>
        days.filter((day) => {
          const range = document.createRange()
          range.selectNodeContents(day)
          return range.getClientRects().length > 1
        }).length,
    )
    expect(split, `${width}px: day numbers on one line`).toBe(0)
  }
})

test('inline and popup embeds follow the width of their own frame', async ({ page, app }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const url = app.url + app.personalPath
  await page.setViewportSize({ width: 1180, height: 1000 })
  for (const [width, layout, slotColumns] of [
    [320, 'stacked', 3],
    [560, 'beside', 2],
    [788, 'columns', 2],
  ] as const) {
    app.setEmbedSnippet(
      `<div style="width: ${width}px" data-hourmere-inline data-hourmere-url="${url}"></div>
      <script defer src="${app.url}/hourmere-embed.js"></script>`,
    )
    await page.goto(`${app.parentUrl}/generated-embed`)
    const iframe = page.locator('[data-hourmere-inline] iframe')
    const frame = iframe.contentFrame()
    await openDay(frame)
    expectLayout(await measure(frame), layout, slotColumns, `${width}px inline`)
    // The reported height keeps the whole page visible without a scrollbar in the frame.
    await expect
      .poll(() => frame.locator('html').evaluate((root) => root.scrollHeight - root.clientHeight))
      .toBeLessThanOrEqual(1)
  }

  await page.setViewportSize({ width: 820, height: 1180 })
  await page.evaluate((target) => {
    ;(
      window as unknown as { Hourmere: { openPopup(options: { url: string }): void } }
    ).Hourmere.openPopup({
      url: target,
    })
  }, url)
  const popup = page.getByRole('dialog').frameLocator('iframe')
  await openDay(popup)
  const found = await measure(popup)
  expect(found.wrappedSlots, 'popup: every time stays on one line').toBe(0)
  expect(found.fits, 'popup: no horizontal scroll').toBe(true)
})
