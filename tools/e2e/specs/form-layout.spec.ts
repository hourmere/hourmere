import type { Page } from '@playwright/test'
import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { openAuditPage } from '../audit-pages.ts'
import { expect, type FixtureApp, test } from '../fixtures.ts'
import { widenText } from '../wide-text.ts'

test.use({ uiAudit: true })

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
})

const LOCALES = ['en-US', 'zh-CN'] as const
const WIDTHS = [320, 390, 820, 1180]
/** Fonts differ between systems, so every width also runs with its text widened. */
const PASSES = [false, true].flatMap((wideText) =>
  (wideText ? [390, 820, 1180] : WIDTHS).map((width) => ({ width, wideText })),
)
const LONG_TITLE = 'Quarterly product and infrastructure planning consultation with the wider team'
const LONG_SLUG = 'quarterly-product-and-infrastructure-planning-consultation-2027'

/** Every visible field stays inside its card, clear of the other fields, without page scroll. */
async function expectFieldsContained(page: Page, scope: string, label: string) {
  const problems = await page.locator(scope).evaluate((root) => {
    const found: string[] = []
    const controls = [
      ...root.querySelectorAll<HTMLElement>(
        'input:not([type="checkbox"], [type="radio"]), select, textarea, button',
      ),
    ].filter((node) => node.checkVisibility() && !node.closest('.sticky-form-actions'))
    if (controls.length < 2) found.push('no fields')
    for (const control of controls) {
      const card = control.closest('.panel')
      if (!card) continue
      const box = control.getBoundingClientRect()
      const edge = card.getBoundingClientRect()
      if (box.left < edge.left - 0.5 || box.right > edge.right + 0.5)
        found.push(`${control.id || control.textContent} leaves its card`)
    }
    const fields = [...root.querySelectorAll('.form-grid > .field')].filter((node) =>
      node.checkVisibility(),
    )
    for (const [index, field] of fields.entries()) {
      const a = field.getBoundingClientRect()
      for (const other of fields.slice(index + 1)) {
        const b = other.getBoundingClientRect()
        if (
          a.left < b.right - 1 &&
          b.left < a.right - 1 &&
          a.top < b.bottom - 1 &&
          b.top < a.bottom - 1
        )
          found.push(`${field.textContent} overlaps ${other.textContent}`)
      }
    }
    const { scrollWidth, clientWidth } = document.documentElement
    if (scrollWidth > clientWidth) {
      const wide = [...document.querySelectorAll('body *')].findLast(
        (node) => node.getBoundingClientRect().right > clientWidth + 0.5,
      )
      found.push(`sideways scroll ${scrollWidth}: ${wide?.tagName} ${wide?.getAttribute('class')}`)
    }
    return found
  })
  expect(problems, label).toEqual([])
}

/** Two controls measured in one frame, so that scrolling to a focused field cannot come between. */
const pair = (page: Page, first: string, second: string) =>
  page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const { top, bottom } = (
          document.querySelector(selector) as Element
        ).getBoundingClientRect()
        return { top, bottom }
      }) as [{ top: number; bottom: number }, { top: number; bottom: number }],
    [first, second],
  )

const box = async (page: Page, selector: string) => {
  const bounds = await page.locator(selector).boundingBox()
  if (!bounds) throw new Error(`${selector} is not laid out`)
  return bounds
}

/** In a row, controls share one line, and each label or error ends right above its control. */
const misalignedRows = (page: Page, scope: string) =>
  page.locator(scope).evaluate((root) => {
    const found: string[] = []
    const rows = new Map<string, number>()
    let paired = 0
    for (const field of root.querySelectorAll('.form-grid > .field')) {
      if (!field.checkVisibility()) continue
      const control = field.querySelector('input, select, textarea') as HTMLElement
      const top = control.getBoundingClientRect().top
      const heading =
        field.querySelector(':scope > .field-error') ??
        field.querySelector(':scope > label, :scope > span')
      const gap = top - (heading as Element).getBoundingClientRect().bottom
      if (gap < 0 || gap > 8) found.push(`${control.id}: ${gap}px under its label`)
      // Fields of one grid that start at the same height are in one row.
      const grid = [...document.querySelectorAll('.form-grid')].indexOf(
        field.parentElement as Element,
      )
      const row = `${grid}:${Math.round(field.getBoundingClientRect().top)}`
      const other = rows.get(row)
      if (other === undefined) rows.set(row, top)
      else {
        paired++
        if (Math.abs(other - top) >= 1) found.push(`${control.id}: ${top - other}px off its row`)
      }
    }
    return { found, paired }
  })

for (const locale of LOCALES)
  test(`editor fields share rows and stay inside their cards in ${locale}`, async ({
    page,
    app,
  }) => {
    test.slow()
    await openAuditPage(page, app, 'event-type-editor-expanded', { locale })
    await page.locator('#title').fill(LONG_TITLE)
    await page.locator('#slug').fill(LONG_SLUG)
    for (const { width, wideText } of PASSES) {
      if (wideText) await widenText(page)
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px${wideText ? ' in wide text' : ''}`
      await expectFieldsContained(page, '.editor', label)
      const pairs = [
        ['#title', '#durationMinutes'],
        ['#slug', '#location-kind'],
        ['#minimumNoticeMinutes', '#bookingWindowDays'],
        ['#maxBookingsPerDay', '#maxBookingsPerMonth'],
        ['#bufferBeforeMinutes', '#bufferAfterMinutes'],
      ] as const
      for (const [first, second] of pairs) {
        const [a, b] = await pair(page, first, second)
        if (width < 820) expect(b.top, `${label}: ${second}`).toBeGreaterThan(a.bottom)
        else expect(Math.abs(a.top - b.top), `${label}: ${first} and ${second}`).toBeLessThan(1)
      }
      const rows = await misalignedRows(page, '.editor')
      expect(rows.found, label).toEqual([])
      if (width >= 820) expect(rows.paired, label).toBeGreaterThan(5)
      // Scrolled to its end, the form shows its last field above the save bar.
      const clear = await page.locator('.editor').evaluate((form) => {
        const bar = form.querySelector('.sticky-form-actions') as HTMLElement
        const last = [...form.querySelectorAll<HTMLElement>('input, select, textarea, button')]
          .filter((node) => node.checkVisibility() && !bar.contains(node))
          .at(-1) as HTMLElement
        window.scrollTo(0, document.documentElement.scrollHeight)
        return last.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top
      })
      expect(clear, `${label}: last field above the save bar`).toBe(true)
    }
  })

for (const locale of LOCALES)
  test(`the editor's status and sharing take one row each in ${locale}`, async ({ page, app }) => {
    await openAuditPage(page, app, 'event-type-editor', { locale })
    const title = page.locator('#title')
    await title.fill('Intro call')
    await page.locator('.sticky-form-actions button').click()
    await expect(page.locator('h1')).toContainText('Intro call')
    const badge = page.locator('.editor-status .badge-success')
    await expect(badge).toBeVisible()
    for (const { width, wideText } of PASSES) {
      if (wideText) await widenText(page)
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px${wideText ? ' in wide text' : ''}`
      const url = await box(page, '.share-url')
      const buttons = await page
        .locator('.share-row :is(a, button)')
        .evaluateAll((nodes) =>
          nodes
            .map((node) => node.getBoundingClientRect())
            .map(({ top, bottom }) => (top + bottom) / 2),
        )
      expect(buttons, label).toHaveLength(3)
      if (width >= 820) {
        // Beside the sidebar an 820px window leaves the form about 548px, where the third
        // button may take a second row.
        const rows = new Set(buttons.map(Math.round)).size
        if (width >= 1180) expect(rows, label).toBe(1)
        else expect(rows, label).toBeLessThanOrEqual(2)
        // Between the two widths, the font decides whether the address gets its own row.
        if (width === 1180)
          expect(Math.abs((buttons[0] as number) - (url.y + url.height / 2)), label).toBeLessThan(2)
        const heading = await box(page, 'h1')
        const status = await badge.boundingBox()
        if (!status) throw new Error('The status is not laid out')
        expect(status.x, label).toBeGreaterThan(heading.x + heading.width)
        expect(status.y, label).toBeLessThan(heading.y + heading.height)
      }
      await expectFieldsContained(page, '.saved-event-share', label)
    }
    // The save button ends the bar; the status text sits before it.
    const bar = await box(page, '.sticky-form-actions')
    const save = await box(page, '.sticky-form-actions button')
    expect(bar.x + bar.width - (save.x + save.width)).toBeLessThanOrEqual(16)
  })

test('a failed configuration check is an amber status whose links open the setting', async ({
  page,
  app,
}) => {
  await page.route('**/api/v1/readiness/self*', async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as components['schemas']['SelfReadinessPage']
    for (const event of body.eventTypes.data) {
      event.enablement = 'disabled'
      event.summary = 'configuration_blocked'
      event.completeness = 'complete'
      event.signals = [
        {
          id: 'effective_event_schedule',
          state: 'configuration_blocker',
          reasonCode: 'default_schedule_required',
          checkedAt: event.evaluatedAt,
          ownerKind: 'member_self',
          fixKind: 'self_availability',
        },
      ]
    }
    await route.fulfill({ response, json: body })
  })
  await openAuditPage(page, app, 'event-type-editor')
  await expect(page.locator('.page-header .editor-status .badge-warning')).toBeVisible()
  for (const { width, wideText } of PASSES) {
    if (wideText) await widenText(page)
    await page.setViewportSize({ width, height: 900 })
    await expectFieldsContained(page, '.editor', `failed check at ${width}px ${wideText}`)
  }
  const enablement = page.locator('#event-enablement')
  await expect(enablement).toBeHidden()
  await page.locator('.editor-status a[href="#event-enablement"]').press('Enter')
  await expect(enablement).toBeFocused()
})

async function openSettings(page: Page, app: FixtureApp, path: string, locale: string) {
  await page
    .context()
    .addCookies([{ name: 'hourmere-language', value: locale, url: app.url, sameSite: 'Lax' }])
  await page.goto(app.url + path)
}

test('settings pair short fields and keep long names inside their cards', async ({ page, app }) => {
  await app.authorizeTeamSession()
  for (const locale of ['en', 'zh-CN']) {
    for (const [path, first, second] of [
      ['/app/team/settings', '#teamName', '#teamSlug'],
      ['/app/settings', '#clock', '#weekStart'],
      ['/app/teams/new', '#teamName', '#teamSlug'],
    ] as const) {
      await openSettings(page, app, path, locale)
      await expect(page.locator(first)).toBeVisible()
      if (path === '/app/team/settings') {
        // The branding and Slack editors are part of this page once opened.
        await page.locator('[aria-controls="branding-editor"]').click()
        await page.locator('[aria-controls="slack-settings"]').click()
        await expect(page.locator('#brand-logo')).toBeVisible()
        await expect(page.locator('#slack-settings .choice-grid')).toBeVisible()
      }
      if (first === '#teamName') await page.locator(first).fill(`${LONG_TITLE} ${LONG_TITLE}`)
      for (const { width, wideText } of PASSES) {
        if (wideText) await widenText(page)
        await page.setViewportSize({ width, height: 900 })
        const label = `${path} ${locale} at ${width}px${wideText ? ' in wide text' : ''}`
        await expectFieldsContained(page, '.form-layout', label)
        expect((await misalignedRows(page, '.form-layout')).found, label).toEqual([])
        const [a, b] = await pair(page, first, second)
        if (width < 820) expect(b.top, label).toBeGreaterThan(a.bottom)
        else expect(Math.abs(a.top - b.top), label).toBeLessThan(1)
      }
    }
  }
})

test('inputs stay level beside a label that wraps', async ({ page, app }) => {
  await openAuditPage(page, app, 'event-type-editor-expanded')
  await page.setViewportSize({ width: 1180, height: 900 })
  // The width the sidebar leaves at 820px.
  await page.locator('.form-layout').evaluate((form: HTMLElement) => {
    form.style.maxWidth = '548px'
  })
  await page.locator('label[for="slotStepMinutes"]').evaluate((label) => {
    label.append(' with a label long enough to take at least two lines in any font')
  })
  const heights = await page
    .locator('label:is([for="scheduleId"], [for="slotStepMinutes"])')
    .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height))
  expect(heights[1]).toBeGreaterThan((heights[0] as number) * 1.5)
  const rows = await misalignedRows(page, '.editor')
  expect(rows.found).toEqual([])
  expect(rows.paired).toBeGreaterThan(5)
})

test('nothing legible shows through the save bar', async ({ page, app }) => {
  await openAuditPage(page, app, 'event-type-editor')
  await page.setViewportSize({ width: 820, height: 900 })
  const bar = page.locator('.sticky-form-actions')
  await expect(bar).toHaveCSS('backdrop-filter', 'blur(16px)')
  await page.emulateMedia({ forcedColors: 'active' })
  await expect(bar).toHaveCSS('backdrop-filter', 'none')
  // An opaque color has no alpha component.
  await expect(bar).toHaveCSS('background-color', /^rgb\(/)
})

/** The bar or button that ends a form never covers its last field, wherever the page is scrolled. */
async function expectLastFieldClear(page: Page, scope: string, label: string) {
  const clear = await page.locator(scope).evaluate((root) => {
    const bar = [...root.querySelectorAll<HTMLElement>('.form-actions')]
      .filter((node) => node.checkVisibility())
      .at(-1)
    if (!bar) return true
    const last = [...root.querySelectorAll<HTMLElement>('input, select, textarea')]
      .filter((node) => node.checkVisibility())
      .filter((node) => bar.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING)
      .at(-1)
    if (!last) return true
    window.scrollTo(0, document.documentElement.scrollHeight)
    return last.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 0.5
  })
  expect(clear, `${label}: last field above the form's actions`).toBe(true)
}

/** Gives one field of a row a longer label and hint, as a translation might. */
async function lengthenNeighbour(page: Page, id: string) {
  await page.locator(`label[for="${id}"]`).evaluate((label) => {
    label.append(' with a label long enough to take at least two lines in any font, and then some')
    const hint = document.createElement('p')
    hint.className = 'hint'
    hint.textContent = 'Help that is long enough to wrap as well. '.repeat(4)
    label.after(hint)
  })
}

for (const locale of LOCALES)
  test(`schedule hours keep start, end and remove on one line in ${locale}`, async ({
    page,
    app,
  }) => {
    test.slow()
    await openAuditPage(page, app, 'availability-editor', { locale })
    await page.locator('section[aria-labelledby="overrides-heading"] > button').click()
    const override = page.locator('.override-form').last()
    await override.locator('input[type="date"]').fill('2030-12-24')
    await override.locator('input[type="checkbox"]').uncheck()
    await page.locator('.weekday .intervals > button').first().click()
    for (const { width, wideText } of PASSES) {
      if (wideText) await widenText(page)
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px${wideText ? ' in wide text' : ''}`
      await expectFieldsContained(page, '.editor', label)
      await expectLastFieldClear(page, '.editor', label)
      expect((await misalignedRows(page, '.editor')).found, label).toEqual([])
      const [name, zone] = await pair(page, '#name', '#timeZone')
      if (width < 820) expect(zone.top, label).toBeGreaterThan(name.bottom)
      else expect(Math.abs(name.top - zone.top), label).toBeLessThan(1)
      const problems = await page.locator('.interval-row').evaluateAll((rows) =>
        rows.flatMap((row) => {
          const [start, end, remove] = [...row.querySelectorAll('input, button')].map((node) =>
            node.getBoundingClientRect(),
          ) as [DOMRect, DOMRect, DOMRect]
          const middles = [start, end, remove].map(({ top, bottom }) => (top + bottom) / 2)
          const found: string[] = []
          if (Math.max(...middles) - Math.min(...middles) > 1) found.push(`lines ${middles}`)
          if (start.right > end.left || end.right > remove.left) found.push('overlap')
          if (remove.right > row.getBoundingClientRect().right + 0.5) found.push('leaves its row')
          // Room for "00:00" and the native picker's icon.
          if (Math.min(start.width, end.width) < 80) found.push(`narrow ${start.width}`)
          return found
        }),
      )
      expect(problems, label).toEqual([])
      // Adding hours and copying the day share the line after the times.
      const lines = await page.locator('.weekday').evaluateAll((days) =>
        days
          .map((day) => [
            day.querySelector('.intervals > button'),
            day.querySelector('.weekday-copy'),
          ])
          .filter(([add]) => add)
          .map((nodes) => nodes.map((node) => (node as Element).getBoundingClientRect().top))
          .map(([add, copy]) => Math.abs((add as number) - (copy as number))),
      )
      expect(Math.max(...lines), label).toBeLessThan(1)
    }
    await page.setViewportSize({ width: 820, height: 900 })
    await lengthenNeighbour(page, 'timeZone')
    expect((await misalignedRows(page, '.editor')).found).toEqual([])
  })

for (const locale of LOCALES)
  test(`the new API key's fields take the room beside the sidebar in ${locale}`, async ({
    page,
    app,
  }) => {
    await openAuditPage(page, app, 'api-keys', { locale })
    for (const { width, wideText } of [...PASSES, { width: 768, wideText: true }]) {
      if (wideText) await widenText(page)
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px${wideText ? ' in wide text' : ''}`
      await expectFieldsContained(page, '.panel:has(> .form-row)', label)
      const cut = await page
        .locator('.form-row > .field')
        .evaluateAll((fields) =>
          fields.filter((field) => field.scrollWidth > field.clientWidth).map((f) => f.textContent),
        )
      expect(cut, label).toEqual([])
      const [name, expiry] = await pair(page, '#key-name', '#key-expiry')
      const [, submit] = await pair(page, '#key-name', '.form-row > .button')
      if (width < 760) expect(expiry.top, label).toBeGreaterThan(name.bottom)
      else expect(Math.abs(expiry.top - name.top), label).toBeLessThan(1)
      // Only a wide card has room for the button on the fields' own line.
      if (width < 1180) expect(submit.top, label).toBeGreaterThan(expiry.bottom)
      else expect(Math.abs(submit.top - expiry.top), label).toBeLessThan(4)
    }
  })

test.describe('with touch', () => {
  test.use({ hasTouch: true, isMobile: true })
  test('removing hours keeps a 44px target beside the times on a phone', async ({ page, app }) => {
    await openAuditPage(page, app, 'availability-editor')
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const target = await page
        .locator('.interval-row .button')
        .first()
        .evaluate((button) => {
          const { width, height } = getComputedStyle(button, '::after')
          return { width: Number.parseFloat(width), height: Number.parseFloat(height) }
        })
      // The transparent layer fills the padding box; the button's border adds two pixels.
      expect(target.width + 2, `${width}px`).toBeGreaterThanOrEqual(44)
      expect(target.height, `${width}px`).toBeGreaterThanOrEqual(44)
      const row = await box(page, '.interval-row >> nth=0')
      const button = await box(page, '.interval-row .button >> nth=0')
      expect(button.y).toBeGreaterThanOrEqual(row.y)
      expect(button.y + button.height).toBeLessThanOrEqual(row.y + row.height)
    }
  })
})

/** Checkboxes for times are equal chips in a grid, each a full-size target. */
async function expectEqualChips(page: Page, scope: string, label: string) {
  const chips = await page.locator(`${scope} .choice-grid > label`).evaluateAll((nodes) =>
    nodes.map((node) => {
      const { top, right, width, height } = node.getBoundingClientRect()
      const checkbox = (node.querySelector('input') as Element).getBoundingClientRect()
      const edge = (node.parentElement as Element).getBoundingClientRect().right
      return { top, width, height, inside: right <= edge + 0.5 && checkbox.right <= right }
    }),
  )
  expect(chips.length, label).toBeGreaterThan(1)
  for (const chip of chips) {
    expect(chip.height, label).toBeGreaterThanOrEqual(44)
    expect(Math.abs(chip.width - (chips[0]?.width ?? 0)), label).toBeLessThan(1)
    expect(chip.inside, label).toBe(true)
  }
}

/** Resizes, and lets the shell swap its sidebar for the top bar before anything is measured. */
async function resizeTo(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth), `${width}px`)
    .toBeLessThanOrEqual(width)
}

/** One form of each kind, with two fields that share a row from tablet width. */
const EDITORS = [
  {
    id: 'host-poll-create',
    form: '.meeting-poll-create',
    row: ['#poll-create-zone', '#poll-create-date'],
    chips: true,
  },
  { id: 'workflow-create', form: '.workflow-editor', row: null, chips: true },
  {
    id: 'routing-manager-rules',
    form: '[data-testid="routing-form-editor"]',
    row: null,
    chips: true,
  },
  { id: 'sso-provider-create', form: 'form.panel.editor', row: null, chips: false },
  { id: 'scim-mapping-link-form', form: '.enterprise-settings', row: null, chips: false },
  // One wide field and its event choices: nothing to pair.
  { id: 'webhooks-create', form: '.webhook-create', row: null, chips: true, single: true },
  { id: 'team-workflow-edit', form: '.workflow-editor', row: null, chips: false },
] as const

for (const locale of LOCALES)
  for (const editor of EDITORS) {
    const { id, form, row, chips } = editor
    test(`${id} keeps its fields level and inside their cards in ${locale}`, async ({
      page,
      app,
    }) => {
      test.slow()
      await openAuditPage(page, app, id, { locale })
      for (const { width, wideText } of PASSES) {
        if (wideText) await widenText(page)
        await resizeTo(page, width)
        const label = `${id} ${locale} at ${width}px${wideText ? ' in wide text' : ''}`
        await expectFieldsContained(page, form, label)
        await expectLastFieldClear(page, form, label)
        const rows = await misalignedRows(page, form)
        expect(rows.found, label).toEqual([])
        if (width >= 820 && !('single' in editor)) expect(rows.paired, label).toBeGreaterThan(0)
        else expect(rows.paired, label).toBe(0)
        if (row) {
          const [a, b] = await pair(page, row[0], row[1])
          if (width < 820) expect(b.top, label).toBeGreaterThan(a.bottom)
          else expect(Math.abs(a.top - b.top), label).toBeLessThan(1)
        }
        if (chips) await expectEqualChips(page, form, label)
      }
      if (!row) return
      await page.setViewportSize({ width: 820, height: 900 })
      await lengthenNeighbour(page, row[1].slice(1))
      expect((await misalignedRows(page, form)).found).toEqual([])
    })
  }
