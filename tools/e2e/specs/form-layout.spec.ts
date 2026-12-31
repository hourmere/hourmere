import type { Page } from '@playwright/test'
import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { openAuditPage } from '../audit-pages.ts'
import { expect, type FixtureApp, test } from '../fixtures.ts'

test.use({ uiAudit: true })

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
})

const LOCALES = ['en-US', 'zh-CN'] as const
const WIDTHS = [320, 390, 820, 1180]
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
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth)
      found.push('sideways scroll')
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

const lines = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((nodes) =>
    nodes.map((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return Math.round(
        range.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(node).lineHeight),
      )
    }),
  )

for (const locale of LOCALES)
  test(`editor fields share rows and stay inside their cards in ${locale}`, async ({
    page,
    app,
  }) => {
    test.slow()
    await openAuditPage(page, app, 'event-type-editor-expanded', { locale })
    await page.locator('#title').fill(LONG_TITLE)
    await page.locator('#slug').fill(LONG_SLUG)
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px`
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
      if (width >= 820)
        expect(
          (await lines(page, '.event-basics > .form-grid > .field > label')).every((n) => n === 1),
          `${label}: labels on one line`,
        ).toBe(true)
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
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px`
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
        expect(new Set(buttons.map(Math.round)).size, label).toBe(1)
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
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    await expectFieldsContained(page, '.editor', `failed check at ${width}px`)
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
    ] as const) {
      await openSettings(page, app, path, locale)
      await expect(page.locator(first)).toBeVisible()
      if (first === '#teamName') await page.locator(first).fill(`${LONG_TITLE} ${LONG_TITLE}`)
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        const label = `${path} ${locale} at ${width}px`
        await expectFieldsContained(page, '.form-layout', label)
        const [a, b] = await pair(page, first, second)
        if (width < 820) expect(b.top, label).toBeGreaterThan(a.bottom)
        else expect(Math.abs(a.top - b.top), label).toBeLessThan(1)
      }
    }
  }
})
