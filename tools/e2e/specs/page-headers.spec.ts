import type { Page } from '@playwright/test'
import { type AuditPageId, openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { mockMemberRows } from '../member-rows-data.ts'
import { mockOtherLists, openInLocale, ROW_WIDTHS } from '../record-rows.ts'
import { widenText } from '../wide-text.ts'

const LOCALES = ['en', 'zh-CN'] as const

/** Every address under /app that needs no record of its own, with its header actions. */
const PATHS: readonly (readonly [path: string, actions: number])[] = [
  ['event-types', 1],
  ['event-types/new', 0],
  ['availability', 2],
  ['availability/new', 0],
  ['availability/troubleshoot', 1],
  ['bookings', 0],
  ['booking-series', 0],
  ['meeting-polls', 1],
  ['meeting-polls/new', 0],
  ['routing-forms', 1],
  ['routing-forms/new', 0],
  ['workflows', 1],
  ['workflows/new', 0],
  ['team/bookings', 0],
  ['analytics', 0],
  ['conferences', 2],
  ['calendars', 0],
  ['connected-apps', 0],
  ['api-keys', 0],
  ['audit-log', 0],
  ['settings', 0],
  ['team/members', 1],
  ['team/settings', 0],
  ['teams/new', 0],
  ['no-such-page', 0],
]

/** Pages about one record, or behind a switch, which the audit helpers prepare. */
const RECORDS: readonly (readonly [id: AuditPageId, actions: number])[] = [
  ['event-type-editor', 0],
  ['availability-editor', 0],
  ['booking-detail', 0],
  ['team-booking-detail', 0],
  ['host-poll-results', 0],
  ['routing-manager-edit', 0],
  ['team-workflow-edit', 0],
  ['team-workflow-run-history', 0],
  ['sso-providers', 1],
  ['sso-domains', 1],
  ['sso-recovery-start', 1],
]

/** What is wrong with the header as drawn now; empty when all is well. */
function headerProblems(actionCount: number): string[] {
  const problems: string[] = []
  const root = document.documentElement
  if (root.scrollWidth > root.clientWidth)
    problems.push(`the page scrolls sideways: ${root.scrollWidth} > ${root.clientWidth}`)
  const titles = [...document.querySelectorAll('h1')].filter((title) => title.checkVisibility())
  if (titles.length !== 1) problems.push(`${titles.length} titles`)
  const header = titles[0]?.closest('.page-intro')
  if (!header) return [...problems, 'the title is outside the page header']

  const actions = [...header.querySelectorAll('.page-actions > *')].filter((action) =>
    action.checkVisibility(),
  )
  if (actions.length !== actionCount) problems.push(`${actions.length} actions`)
  const primary = actions.filter((action) => action.matches('.button-primary'))
  if (primary.length > 1) problems.push(`${primary.length} primary actions`)
  if (primary[0] && primary[0] !== actions.at(-1)) problems.push('the primary action is not last')
  const boxes = actions.map((action) => action.getBoundingClientRect())
  const middles = boxes.map((box) => box.top + box.height / 2)
  if (Math.max(...middles) - Math.min(...middles) > 1) problems.push('the actions are split up')
  const outer = header.getBoundingClientRect()
  for (const box of boxes)
    if (box.left < outer.left - 1 || box.right > outer.right + 1)
      problems.push('an action leaves the header')
  const title = titles[0]?.getBoundingClientRect()
  const first = boxes[0]
  const last = boxes.at(-1)
  if (title && first && last) {
    // Beside the title they end the row; below it they start where it does.
    const beside = first.top < title.bottom && last.bottom > title.top
    if (beside ? Math.abs(last.right - outer.right) > 1 : Math.abs(first.left - outer.left) > 1)
      problems.push('the actions are not aligned with the header')
  }

  // Anything drawn after the header starts below it.
  for (const element of document.querySelectorAll('main *')) {
    if (!(header.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    if (header.contains(element) || !element.checkVisibility()) continue
    if (element.closest('.visually-hidden')) continue
    const box = element.getBoundingClientRect()
    if (box.width > 1 && box.height > 1 && box.top < outer.bottom - 1) {
      problems.push(`<${element.tagName.toLowerCase()} class="${element.className}"> is too high`)
      break
    }
  }
  return problems
}

async function expectHeader(page: Page, actions: number, label: string) {
  for (const wide of [false, true]) {
    if (wide) await widenText(page)
    for (const width of ROW_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      // The shell moves the space switcher in script, a moment after the width changes.
      await expect
        .poll(() => page.evaluate(headerProblems, actions), {
          message: `${label} at ${width}px${wide ? ' in wide text' : ''}`,
          timeout: 3_000,
        })
        .toEqual([])
    }
  }
}

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
})

for (const locale of LOCALES) {
  test(`every admin page has the same header ${locale}`, async ({ page, app }) => {
    test.setTimeout(180_000)
    await app.auditSignIn(true, locale, 'team')
    const me = await (await page.request.get(`${app.url}/api/v1/me`)).json()
    await mockMemberRows(page, app)
    await mockOtherLists(page, me.organization.id)
    for (const [path, actions] of PATHS) {
      await page.setViewportSize({ width: 820, height: 900 })
      await openInLocale(page, app, `/app/${path}`, locale)
      await expect(page.locator('.page-actions > *')).toHaveCount(actions)
      await expect(page.locator('main .page-skeleton')).toHaveCount(0)
      await expectHeader(page, actions, path)
    }
  })

  test.describe(() => {
    test.use({ uiAudit: true })
    test(`record pages have the same header ${locale}`, async ({ page, app }) => {
      test.setTimeout(180_000)
      for (const [id, actions] of RECORDS) {
        await page.setViewportSize({ width: 820, height: 900 })
        await openAuditPage(page, app, id, { locale: locale === 'en' ? 'en-US' : locale })
        // The list shows its detail in place; its own address has the page.
        if (id === 'team-booking-detail') await page.goto(page.url())
        await expectHeader(page, actions, id)
      }
    })
  })

  test(`only a phone repeats the team and role under the title ${locale}`, async ({
    page,
    app,
  }) => {
    await app.auditSignIn(true, locale, 'team')
    await mockMemberRows(page, app)
    const role = locale === 'en' ? 'Owner' : '所有者'
    const paths = ['team/bookings', 'team/members', 'team/settings', 'analytics', 'audit-log']
    for (const path of paths) {
      await openInLocale(page, app, `/app/${path}`, locale)
      const line = page.locator('.page-context')
      await expect(line).toContainText(role)
      for (const width of ROW_WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await expect(line, `${path} at ${width}px`).toBeVisible({ visible: width < 760 })
        if (width < 760) expect((await line.boundingBox())?.height).toBeLessThan(30)
        else await expect(page.locator('.space-role')).toHaveText(role)
      }
    }
    // The two that a personal space has as well name no team there.
    await app.auditSignIn(true, locale)
    await page.setViewportSize({ width: 390, height: 900 })
    for (const path of ['analytics', 'audit-log']) {
      await openInLocale(page, app, `/app/${path}`, locale)
      await expect(page.locator('main h1')).toBeVisible()
      await expect(page.locator('.page-context'), path).toHaveCount(0)
    }
  })

  test(`the report's language is chosen beside its time zone ${locale}`, async ({ page, app }) => {
    await app.auditSignIn(true, locale, 'team')
    await openInLocale(page, app, '/app/analytics', locale)
    const card = page.locator('.analytics-filters')
    const language = card.locator('.language-picker select')
    const zone = card.locator('#timeZone')
    await expect(language).toBeVisible()
    for (const wide of [false, true]) {
      if (wide) await widenText(page)
      for (const width of ROW_WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        const [picker, field, box] = [
          await language.boundingBox(),
          await zone.boundingBox(),
          await card.boundingBox(),
        ]
        if (!picker || !field || !box) throw new Error('The report filters are not drawn')
        expect(picker.x + picker.width).toBeLessThanOrEqual(box.x + box.width)
        if (width > 390) {
          expect(Math.abs(picker.y + picker.height - field.y - field.height)).toBeLessThanOrEqual(1)
          expect(picker.x).toBeGreaterThan(field.x + field.width)
        }
      }
    }
  })
}

test.describe(() => {
  test.use({ automaticMeet: true })
  test('a booking series keeps its actions in the header', async ({ page, app }) => {
    const { seriesId } = await app.hostSeries.seed()
    await app.auditSignIn(true, 'en', 'team')
    for (const locale of LOCALES) {
      await openInLocale(page, app, `/app/booking-series/${seriesId}`, locale)
      await expect(page.locator('.page-actions > *')).toHaveCount(2)
      await expectHeader(page, 2, `booking series ${locale}`)
    }
  })
})
