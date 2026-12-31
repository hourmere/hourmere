import { openAuditPage } from '../audit-pages.ts'
import { revealEventSetting } from '../event-settings.ts'
import {
  eventRow,
  LONG_BOOKING_HANDLE,
  LONG_BOOKING_SLUG,
  measureBookingLinkPreview,
  measureEventRow,
  mockEventRowStates,
  SHORT_BOOKING_SLUG,
  setLongBookingPath,
  widenText,
} from '../event-types-table.ts'
import { expect, test } from '../fixtures.ts'

test.use({ uiAudit: true })

for (const locale of ['en-US', 'zh-CN'] as const) {
  test(`analytics dates fit narrow screens and align when paired ${locale}`, async ({
    page,
    app,
  }) => {
    await openAuditPage(page, app, 'analytics', { locale })
    for (const width of [320, 360, 520]) {
      await page.setViewportSize({ width, height: 844 })
      const geometry = await page
        .locator('.analytics-date-range')
        .first()
        .evaluate((pair) => {
          const [start, end] = [...pair.querySelectorAll('input')].map((input) =>
            input.getBoundingClientRect(),
          )
          if (!start || !end) throw new Error('Date pair missing')
          return {
            startWidth: start.width,
            endWidth: end.width,
            stacked: end.top >= start.bottom,
            aligned: Math.abs(start.bottom - end.bottom) < 1,
          }
        })
      expect(geometry.startWidth).toBeGreaterThanOrEqual(180)
      expect(geometry.endWidth).toBeGreaterThanOrEqual(180)
      expect(width < 520 ? geometry.stacked : geometry.aligned).toBe(true)
    }
  })

  test(`edited save bar stays compact and clears keyboard focus ${locale}`, async ({
    page,
    app,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await openAuditPage(page, app, 'event-type-editor', { locale })
    const title = page.locator('#title')
    await title.fill(`${await title.inputValue()} edited`)
    const bar = page.locator('.sticky-form-actions')
    await expect(bar).toHaveAttribute('data-sticky', 'true')
    expect(await bar.evaluate((node) => node.getBoundingClientRect().height)).toBeLessThanOrEqual(
      568 * 0.25,
    )
    await expect(bar.locator('a')).toHaveCount(0)
    const description = page.locator('#description')
    await revealEventSetting(description)
    const summary = description.locator('xpath=ancestor::details[1]').locator(':scope > summary')
    await summary.focus()
    await summary.press('Tab')
    await expect(description).toBeFocused()
    const isClear = () =>
      description.evaluate((field) => {
        const bar = document.querySelector('.sticky-form-actions')?.getBoundingClientRect()
        const topbar = document.querySelector('.topbar')?.getBoundingClientRect()
        const rect = field.getBoundingClientRect()
        return Boolean(bar && topbar && rect.bottom < bar.top && rect.top > topbar.bottom)
      })
    await expect.poll(isClear).toBe(true)
    await description.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(description).toBeFocused()
    await expect.poll(isClear).toBe(true)
    // Simulate enlarged text / a wrapped status exceeding the same measured budget.
    await bar.evaluate((node) => {
      node.style.minHeight = '180px'
    })
    await expect(bar).toHaveAttribute('data-sticky', 'false')
    await expect(bar).toHaveCSS('position', 'static')
  })

  test(`event-type rows stay compact with their controls on one line ${locale}`, async ({
    page,
    app,
  }) => {
    await openAuditPage(page, app, 'event-types', { locale })
    const row = eventRow(page, SHORT_BOOKING_SLUG)
    // Present at every width, even where the words are only exposed to assistive technology.
    await expect(row.locator('.badge-success')).toHaveText(
      locale === 'zh-CN' ? '配置检查通过' : 'Configuration checks passed',
    )
    for (const [width, controls, stateDrawn] of [
      [320, 3, false],
      [390, 3, false],
      // Beside the sidebar an 820px window leaves the list about 548px: too narrow for the words.
      [820, 4, false],
      [1180, 4, true],
    ] as const) {
      await page.setViewportSize({ width, height: 900 })
      const geometry = await measureEventRow(row)
      const { height, ...rest } = geometry
      expect(height, `${width}px height`).toBeLessThanOrEqual(90)
      expect(height, `${width}px height`).toBeGreaterThanOrEqual(64)
      expect(rest, `${width}px`).toEqual({
        titleLines: 1,
        controls,
        controlsAligned: true,
        overlap: false,
        textInside: true,
        linkLines: 1,
        slugOverflow: false,
        slugStartVisible: true,
        fullUrlTitle: true,
        stateDrawn,
        documentOverflow: false,
      })
    }
    // At 200% text a phone row moves its controls below instead of squeezing the link away.
    await page.setViewportSize({ width: 390, height: 900 })
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    const enlarged = await measureEventRow(row)
    expect(enlarged.slugStartVisible, 'enlarged slug').toBe(true)
    expect(enlarged.controls, 'enlarged controls').toBe(3)
    expect(enlarged.documentOverflow, 'enlarged document').toBe(false)
  })

  // Fonts differ between systems, so the same checks run again with every glyph set wider.
  for (const wideText of [false, true])
    test(`every row state keeps its controls beside its text ${locale}${wideText ? ' in wide text' : ''}`, async ({
      page,
      app,
    }) => {
      const slugs = await mockEventRowStates(page, locale === 'zh-CN')
      await app.auditSignIn(true, locale)
      await page.goto(`${app.url}/app/event-types`)
      await expect(page.locator('.row-list .badge-success')).toHaveCount(3)
      if (wideText) await widenText(page)
      // 580px leaves the list the 548px that a tablet has beside a sidebar.
      for (const width of [390, 580, 820, 1180]) {
        await page.setViewportSize({ width, height: 900 })
        for (const [index, slug] of slugs.entries()) {
          const label = `${width}px ${slug}`
          const geometry = await measureEventRow(eventRow(page, slug))
          expect(geometry, label).toMatchObject({
            controls: width === 390 ? 3 : 4,
            controlsAligned: true,
            overlap: false,
            textInside: true,
            linkLines: 1,
            slugStartVisible: true,
            documentOverflow: false,
          })
          // The first row has nothing to wrap.
          if (index === 0) expect(geometry.height, label).toBeLessThanOrEqual(90)
        }
      }
    })

  test(`a finger reaches the editor and the booking page separately ${locale}`, async ({
    page,
    app,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Fine pointers keep the text of the row selectable')
    await openAuditPage(page, app, 'event-types', { locale })
    const row = eventRow(page, SHORT_BOOKING_SLUG)
    for (const width of [320, 390, 820]) {
      await page.setViewportSize({ width, height: 844 })
      await row.evaluate((node) => node.scrollIntoView({ block: 'center' }))
      // Touch must not make the row taller than it is with a mouse.
      expect((await measureEventRow(row)).height, `${width}px height`).toBeLessThanOrEqual(70)
      const targets = await row.evaluate((node) => {
        const name = node.querySelector('.row-name') as HTMLElement
        const path = node.querySelector('.booking-link-path') as HTMLElement
        const box = node.getBoundingClientRect()
        const hit = (x: number, y: number) => document.elementFromPoint(x, y)
        // The tallest unbroken run, at one place, that opens the target.
        const run = (target: HTMLElement, x: number) => {
          let longest = 0
          let current = 0
          for (let y = Math.ceil(box.top); y < box.bottom; y++) {
            current = target.contains(hit(x, y)) ? current + 1 : 0
            longest = Math.max(longest, current)
          }
          return longest
        }
        const columns = Array.from({ length: 44 }, (_, index) => box.left + 2 + index)
        const drawn = path.getBoundingClientRect()
        const inside = [0.1, 0.5, 0.9].flatMap((x) =>
          [0.1, 0.5, 0.9].map((y) =>
            path.contains(hit(drawn.left + drawn.width * x, drawn.top + drawn.height * y)),
          ),
        )
        const text = name.getBoundingClientRect()
        return {
          nameHeight: Math.min(...columns.map((x) => run(name, x))),
          nameText: name.contains(hit(text.left + text.width / 2, text.top + text.height / 2)),
          pathHeight: run(path, drawn.left + drawn.width / 2),
          pathWhole: inside.every(Boolean),
        }
      })
      // A clear square of at least 44px opens the editor; the path keeps all of its own box.
      expect(targets.nameHeight, `${width}px name`).toBeGreaterThanOrEqual(44)
      expect(targets.nameText, `${width}px name text`).toBe(true)
      expect(targets.pathHeight, `${width}px path`).toBeGreaterThanOrEqual(24)
      expect(targets.pathWhole, `${width}px path is not covered`).toBe(true)
    }
    // The details beside the path belong to the name.
    const duration = await row.locator('.row-meta > :first-child').boundingBox()
    if (!duration) throw new Error('The row has no duration')
    await page.touchscreen.tap(duration.x + 5, duration.y + duration.height / 2)
    await expect(page).toHaveURL(/\/app\/event-types\/[0-9a-f-]+$/)
  })

  test(`a very long title and link grow their row without overlap ${locale}`, async ({
    page,
    app,
  }) => {
    await setLongBookingPath(page, app)
    const state = await app.auditState()
    const response = await page.request.patch(
      `${app.url}/api/v1/event-types/${state.eventTypeId}`,
      {
        headers: { origin: app.url, 'X-Expected-Organization-Id': state.organizationId },
        data: { title: `${'Planning session '.repeat(8)}${'x'.repeat(50)}` },
      },
    )
    expect(response.status()).toBe(200)
    await page.goto(`${app.url}/app/event-types`)
    const row = eventRow(page, LONG_BOOKING_SLUG)
    await expect(row).toBeVisible()
    for (const width of [320, 390, 820, 1180]) {
      await page.setViewportSize({ width, height: 900 })
      const geometry = await measureEventRow(row)
      expect(geometry.titleLines, `${width}px title`).toBeGreaterThan(1)
      expect(geometry.controlsAligned, `${width}px controls`).toBe(true)
      expect(geometry.overlap, `${width}px overlap`).toBe(false)
      expect(geometry.linkLines, `${width}px link`).toBe(1)
      expect(geometry.slugOverflow, `${width}px slug clips`).toBe(true)
      expect(geometry.slugStartVisible, `${width}px slug start`).toBe(true)
      expect(geometry.documentOverflow, `${width}px document`).toBe(false)
      const inside = await row.evaluate((node) => {
        const outer = node.getBoundingClientRect()
        return [...node.querySelectorAll('.row-name, .row-meta, .row-actions')].every((part) => {
          const box = part.getBoundingClientRect()
          return box.top >= outer.top - 1 && box.bottom <= outer.bottom + 1
        })
      })
      expect(inside, `${width}px contained`).toBe(true)
    }
  })

  test(`copying a row's link reports it without moving the row ${locale}`, async ({
    page,
    app,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openAuditPage(page, app, 'event-types', { locale })
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => {} },
      })
    })
    const row = eventRow(page, SHORT_BOOKING_SLUG)
    const before = await row.boundingBox()
    await row.getByRole('button', { name: locale === 'zh-CN' ? /^复制链接/ : /^Copy link/ }).click()
    const status = row.locator('.copy-status')
    await expect(status).toHaveText(locale === 'zh-CN' ? '已复制' : 'Copied')
    await expect(status).toBeInViewport({ ratio: 1 })
    expect(await row.boundingBox()).toEqual(before)
  })

  test(`row menu works from the keyboard ${locale}`, async ({ page, app }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await openAuditPage(page, app, 'event-types', { locale })
    const more = page
      .getByRole('button', {
        name: locale === 'zh-CN' ? /的更多操作$/ : /^More actions for /,
      })
      .first()
    await more.focus()
    await page.keyboard.press('ArrowDown')
    await expect(
      page.getByRole('menuitem', {
        name: locale === 'zh-CN' ? '复制' : 'Duplicate',
        exact: true,
      }),
    ).toBeFocused()
    await page.keyboard.press('ArrowDown')
    const embed = page.getByRole('menuitem', {
      name: locale === 'zh-CN' ? '嵌入' : 'Embed',
      exact: true,
    })
    await expect(embed).toBeFocused()
    await embed.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByRole('textbox', {
        name: locale === 'zh-CN' ? '嵌入代码' : 'Embed code',
        exact: true,
      }),
    ).toHaveValue(/hourmere-embed\.js/)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(more).toBeFocused()
  })

  test(`editor booking-link preview keeps the slug beside a long handle on narrow screens ${locale}`, async ({
    page,
    app,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await setLongBookingPath(page, app)
    await openAuditPage(page, app, 'event-type-editor', { locale })
    const preview = page.locator('.booking-link .preview').filter({ hasText: LONG_BOOKING_HANDLE })
    await expect(preview).toBeVisible()
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 568 })
      // Long handle and long slug: both clip, on one line, with the slug's start readable.
      const geometry = await measureBookingLinkPreview(preview)
      expect(geometry.lines, `${width}px lines`).toBe(1)
      expect(geometry.slugOverflow, `${width}px long slug clips`).toBe(true)
      expect(geometry.handleOverflow, `${width}px long handle clips`).toBe(true)
      expect(geometry.unusedPathWidth, `${width}px handle fills the preview`).toBeLessThan(1)
      expect(geometry.slugStartVisible, `${width}px slug start visible`).toBe(true)
      expect(geometry.fullUrlTitle, `${width}px full URL title`).toBe(true)
      expect(geometry.ellipsis, `${width}px ellipsis`).toBe('ellipsis')
      expect(geometry.documentFits, `${width}px document`).toBe(true)
    }
    // Long handle and short slug: only the handle clips, and the whole slug stays visible.
    await page.locator('#slug').fill('intro')
    await expect(preview).toHaveText(`/${LONG_BOOKING_HANDLE}/intro`)
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 568 })
      const geometry = await measureBookingLinkPreview(preview)
      expect(geometry.lines, `${width}px short slug lines`).toBe(1)
      expect(geometry.handleOverflow, `${width}px short slug handle clips`).toBe(true)
      expect(geometry.slugOverflow, `${width}px short slug whole`).toBe(false)
      expect(geometry.unusedPathWidth, `${width}px short slug handle fills`).toBeLessThan(1)
      expect(geometry.slugStartVisible, `${width}px short slug visible`).toBe(true)
      expect(geometry.documentFits, `${width}px short slug document`).toBe(true)
    }
    // When the whole path fits, nothing is clipped: no cap trims the handle to a stub.
    await page.setViewportSize({ width: 1280, height: 900 })
    const whole = await measureBookingLinkPreview(preview)
    expect(whole.lines, '1280px lines').toBe(1)
    expect(whole.handleOverflow, '1280px handle unclipped').toBe(false)
    expect(whole.slugOverflow, '1280px slug unclipped').toBe(false)
    expect(whole.fullUrlTitle, '1280px full URL title').toBe(true)
  })

  test(`long booking links retain one line and ellipsis with touch ${locale}`, async ({
    page,
    app,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await openAuditPage(page, app, 'event-types', { locale })
    const documentFits = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      )
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 568 })
      await expect.poll(documentFits).toBe(true)
    }
    await page.setViewportSize({ width: 320, height: 568 })
    const state = await app.auditState()
    const slug = `long-${'booking-'.repeat(6)}link`
    const response = await page.request.patch(
      `${app.url}/api/v1/event-types/${state.eventTypeId}`,
      {
        headers: { origin: app.url, 'X-Expected-Organization-Id': state.organizationId },
        data: { slug },
      },
    )
    expect(response.status()).toBe(200)
    await page.reload()
    const link = page.locator('.booking-link a').filter({ hasText: slug })
    await expect(link).toBeVisible()
    await expect(link.locator('wbr')).toHaveCount(0)
    const geometry = await measureEventRow(eventRow(page, slug))
    expect(geometry.slugOverflow).toBe(true)
    await expect(link.locator('.booking-link-slug')).toHaveCSS('text-overflow', 'ellipsis')
    expect(geometry.linkLines).toBe(1)
    expect(geometry.slugStartVisible).toBe(true)
    expect(geometry.fullUrlTitle).toBe(true)
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 568 })
      await expect.poll(documentFits).toBe(true)
    }
  })
}
