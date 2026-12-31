import type { Page } from '@playwright/test'
import { openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'

test.use({ uiAudit: true })

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
})

const LOCALES = ['en-US', 'zh-CN'] as const
const WIDTHS = [320, 390, 820, 1180]

async function expectNoSidewaysScroll(page: Page, label: string) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
    label,
  ).toBe(true)
}

for (const locale of LOCALES)
  test(`the event list draws a switch and plain names in ${locale}`, async ({ page, app }) => {
    await openAuditPage(page, app, 'event-types', { locale })
    const row = page.locator('.row-list > .row').first()
    const toggle = row.getByRole('switch')
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px`
      const sizes = await toggle.evaluate((node) => {
        const track = getComputedStyle(node, '::before')
        const { width, height } = node.getBoundingClientRect()
        return { width, height, track: [track.width, track.height] }
      })
      expect(sizes, label).toEqual({ width: 44, height: 44, track: ['40px', '24px'] })
      await expectNoSidewaysScroll(page, label)
    }
    const name = row.locator('.row-name')
    await expect(name).toHaveCSS('text-decoration-line', 'none')
    await name.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(name).toBeFocused()
    await expect(name).toHaveCSS('text-decoration-line', 'underline')
    // The switch works from the keyboard, and its thumb moves as well as its color.
    const thumb = () => toggle.evaluate((node) => getComputedStyle(node, '::after').transform)
    const on = await thumb()
    await toggle.press('Space')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect.poll(thumb).not.toBe(on)
    await toggle.press('Space')
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
  })

test('editor fields, checkboxes and disclosures keep their sizes', async ({ page, app }) => {
  for (const locale of LOCALES) {
    await openAuditPage(page, app, 'event-type-editor-expanded', { locale })
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px`
      const layout = await page.locator('.editor').evaluate((editor) => {
        const visible = <E extends Element>(selector: string) =>
          [...editor.querySelectorAll<E>(selector)].filter((node) => node.getClientRects().length)
        const heights = (selector: string) => [
          ...new Set(visible(selector).map((node) => node.getBoundingClientRect().height)),
        ]
        return {
          fields: heights('input:not([type="checkbox"], [type="radio"]), select'),
          boxes: heights('input:is([type="checkbox"], [type="radio"])'),
          marks: [
            ...new Set(
              visible('input[type="checkbox"]:not(.switch)').map(
                (node) => getComputedStyle(node, '::before').width,
              ),
            ),
          ],
          summaries: visible('summary').map((summary) => {
            const box = summary.getBoundingClientRect()
            const card = (summary.parentElement as Element).getBoundingClientRect()
            return {
              fits: summary.scrollWidth <= summary.clientWidth,
              fullWidth: Math.abs(box.width - card.width) <= 1,
              tall: box.height >= 40,
              marker: getComputedStyle(summary).display,
            }
          }),
        }
      })
      expect(layout.fields, label).toEqual([40])
      expect(layout.boxes, label).toEqual([24])
      expect(layout.marks, label).toEqual(['18px'])
      expect(layout.summaries.length, label).toBeGreaterThan(5)
      for (const summary of layout.summaries)
        expect(summary, label).toEqual({
          fits: true,
          fullWidth: true,
          tall: true,
          marker: 'grid',
        })
      await expectNoSidewaysScroll(page, label)
    }
  }
  const enabled = page.locator('#event-enablement')
  await expect(enabled).toHaveRole('checkbox')
  await expect(enabled).toBeChecked()
  await enabled.press('Space')
  await expect(enabled).not.toBeChecked()
})

test.describe('with a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('small buttons answer a finger over 44px without being drawn larger', async ({
    page,
    app,
  }) => {
    await openAuditPage(page, app, 'event-types')
    // Narrow rows drop Edit, whose record name already opens the editor.
    await page.setViewportSize({ width: 820, height: 1180 })
    const edit = page.locator('.row-actions a').first()
    await expect(edit).toBeVisible()
    await edit.evaluate((node) => node.scrollIntoView({ block: 'center' }))
    const target = await edit.evaluate((node) => {
      const box = node.getBoundingClientRect()
      const x = box.left + box.width / 2
      const hits = (y: number) => node.contains(document.elementFromPoint(x, y))
      return { height: box.height, above: hits(box.top - 4), inside: hits(box.top + 4) }
    })
    expect(target).toEqual({ height: 32, above: true, inside: true })
    await expectNoSidewaysScroll(page, 'touch')
  })
})
