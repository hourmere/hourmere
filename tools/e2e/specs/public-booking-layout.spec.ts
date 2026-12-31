import type { FrameLocator, Page } from '@playwright/test'
import { formatDatePieces } from '../../../apps/web/src/public/time.ts'
import { expect, test } from '../fixtures.ts'

type Scope = Page | FrameLocator

/** The app's content security policy blocks style elements, but not constructed sheets. */
async function widenText(scope: Scope) {
  await scope.locator('html').evaluate((root) => {
    const view = root.ownerDocument.defaultView
    if (!view) throw new Error('The page has no window')
    const sheet = new view.CSSStyleSheet()
    sheet.replaceSync('* { letter-spacing: 0.1em !important }')
    root.ownerDocument.adoptedStyleSheets.push(sheet)
  })
}

async function openDay(scope: Scope) {
  const grid = scope.locator('.calendar-grid')
  await expect(grid).toHaveAttribute('aria-busy', 'false')
  // A future month always offers a full day of times.
  await scope.locator('.calendar-nav button').last().click()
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
    /** A label is whole when it is one line that its button or cell contains. */
    const whole = (element: Element) => {
      const around = element.getBoundingClientRect()
      const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      const lines: DOMRect[] = []
      while (texts.nextNode()) {
        const range = document.createRange()
        range.selectNodeContents(texts.currentNode)
        lines.push(...range.getClientRects())
      }
      return (
        new Set(lines.map(({ top }) => Math.round(top))).size === 1 &&
        lines.every(({ left, right }) => left >= around.left - 0.5 && right <= around.right + 0.5)
      )
    }
    const broken = (selector: string) =>
      [...document.querySelectorAll(selector)]
        .filter((element) => !whole(element))
        .map((element) => element.textContent)
    const slots = [...layout.querySelectorAll('.slots button')]
    const root = document.documentElement
    return {
      info: box('.event-info'),
      main: box('.booking-main'),
      calendar: box('.picker-calendar'),
      times: box('.picker-slots'),
      dayWidth: box('.day').width,
      slotColumns: new Set(slots.map((slot) => Math.round(slot.getBoundingClientRect().left))).size,
      brokenLabels: {
        times: broken('.slots button'),
        weekdays: broken('.calendar-grid th'),
        days: broken('.calendar-grid .day'),
        header: broken('.public-language .button > span:not(.visually-hidden)'),
      },
      fits: root.scrollWidth <= root.clientWidth,
    }
  })
}

const noBrokenLabels = { times: [], weekdays: [], days: [], header: [] }

function expectLayout(
  found: Awaited<ReturnType<typeof measure>>,
  layout: 'columns' | 'beside' | 'stacked',
  /** An exact count, or the most that fit where the font decides. */
  slotColumns: number | { most: number },
  label: string,
) {
  expect(found.fits, `${label}: no horizontal scroll`).toBe(true)
  expect(found.times.right, `${label}: times stay inside the card`).toBeLessThanOrEqual(
    found.main.right,
  )
  expect(found.brokenLabels, `${label}: labels stay whole`).toEqual(noBrokenLabels)
  if (typeof slotColumns === 'number')
    expect(found.slotColumns, `${label}: time columns`).toBe(slotColumns)
  else expect(found.slotColumns, `${label}: time columns`).toBeLessThanOrEqual(slotColumns.most)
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
  [820, 'columns', { most: 2 }],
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

test('text at 200% returns to the stacked layout and keeps labels whole', async ({ page, app }) => {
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
    expect(found.times.top, `${width}px: times below the calendar`).toBeGreaterThanOrEqual(
      found.calendar.bottom,
    )
    expect(found.brokenLabels.times, `${width}px: times stay whole`).toEqual([])
    expect(found.brokenLabels.weekdays, `${width}px: weekday names stay whole`).toEqual([])
    expect(found.brokenLabels.days, `${width}px: day numbers stay whole`).toEqual([])
  }
})

test('inline and popup embeds follow the width of their own frame', async ({ page, app }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const url = app.url + app.personalPath
  await page.setViewportSize({ width: 1180, height: 1000 })
  for (const [width, layout, slotColumns] of [
    [320, 'stacked', 3],
    [560, 'beside', 2],
    [788, 'columns', { most: 2 }],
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
  expectLayout(await measure(popup), 'columns', { most: 2 }, 'popup')
})

// Fonts differ between systems, so each case also runs with its text widened.
for (const [locale, time] of [
  ['en', /^\d{1,2}:\d{2} [AP]M$/],
  ['es', /^\d{1,2}:\d{2}$/],
  ['zh-CN', /^\d{2}:\d{2}$/],
] as const)
  test(`${locale} labels stay whole in any font on the page and in the popup`, async ({
    page,
    app,
  }) => {
    test.setTimeout(90_000)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page
      .context()
      .addCookies([{ name: 'hourmere-language', value: locale, url: app.url, sameSite: 'Lax' }])
    const url = app.url + app.personalPath
    app.setEmbedSnippet(`<script defer src="${app.url}/hourmere-embed.js"></script>`)
    for (const wideText of [false, true])
      for (const width of [700, 820, 1180]) {
        const label = `${locale} at ${width}px${wideText ? ' in wide text' : ''}`
        await page.setViewportSize({ width, height: 1000 })
        await page.goto(url)
        await expect(page.locator('html')).toHaveAttribute('lang', locale)
        await openDay(page)
        await expect(page.locator('.slots button').first()).toHaveText(time)
        // Widen after the times are drawn: the columns must follow a font that loads late.
        if (wideText) await widenText(page)
        await expect
          .poll(async () => (await measure(page)).brokenLabels, { message: label })
          .toEqual(noBrokenLabels)
        const layout = width === 700 ? 'beside' : 'columns'
        expectLayout(await measure(page), layout, { most: 2 }, label)

        await page.goto(`${app.parentUrl}/generated-embed`)
        await page.waitForFunction(() => 'Hourmere' in window)
        await page.evaluate(
          ([target, language]) => {
            const embed = window as unknown as {
              Hourmere: { openPopup(options: { url: string; language: string }): void }
            }
            embed.Hourmere.openPopup({ url: target, language })
          },
          [url, locale] as const,
        )
        const popup = page.getByRole('dialog').frameLocator('iframe')
        await expect(popup.locator('html')).toHaveAttribute('lang', locale)
        await openDay(popup)
        if (wideText) await widenText(popup)
        await expect
          .poll(async () => (await measure(popup)).brokenLabels, { message: `${label} popup` })
          .toEqual(noBrokenLabels)
        const found = await measure(popup)
        expect(found.fits, `${label} popup: no horizontal scroll`).toBe(true)
        expect(found.slotColumns, `${label} popup: time columns`).toBeLessThanOrEqual(2)
      }
  })

test('the chosen date only breaks between its weekday and its date', async ({ page, app }) => {
  test.slow()
  for (const language of ['en', 'zh-CN', 'de', 'es', 'fr', 'pt-BR']) {
    await page
      .context()
      .addCookies([{ name: 'hourmere-language', value: language, url: app.url, sameSite: 'Lax' }])
    await page.setViewportSize({ width: 820, height: 1180 })
    await page.goto(app.url + app.personalPath)
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    await openDay(page)
    await page.locator('.slots button').first().click()
    const date = page.locator('.chosen-time strong')
    await expect(date.locator('.date-piece')).toHaveCount(2)
    // Every weekday beside every month, with two-digit days.
    const samples = Array.from({ length: 366 }, (_, index) =>
      formatDatePieces(Date.UTC(2032, 0, 1 + index, 12), 'UTC', language),
    )
    for (const wide of [false, true]) {
      if (wide) await widenText(page)
      for (const width of [390, 700, 744, 760, 820, 1180]) {
        await page.setViewportSize({ width, height: 1180 })
        const broken = await date.evaluate((element, samples) => {
          const pieces = [...element.querySelectorAll('.date-piece')]
          const edge = element.parentElement?.getBoundingClientRect().right ?? 0
          const found = new Set<string>()
          for (const sample of samples) {
            pieces.forEach((piece, index) => {
              piece.textContent = sample[index] ?? ''
            })
            for (const piece of pieces) {
              const text = piece.firstChild as Text
              const range = document.createRange()
              range.selectNodeContents(piece)
              if ([...range.getClientRects()].some(({ right }) => right > edge + 0.5))
                found.add(`${text.data} is cut off`)
              // Only a date wider than the box may give up its year; day and month stay together.
              const year = text.data.search(/,? (de )?\d{4}$/)
              if (year > 0) range.setEnd(text, year)
              if (new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1)
                found.add(text.data)
            }
          }
          return [...found]
        }, samples)
        // In wide text the narrowest box can be too small for a day and its month as well.
        const unexpected = broken.filter(
          (text) => !wide || !/\d/.test(text) || /cut off/.test(text),
        )
        expect(unexpected, `${language} at ${width}px${wide ? ' in wide text' : ''}`).toEqual([])
      }
    }
  }
})
