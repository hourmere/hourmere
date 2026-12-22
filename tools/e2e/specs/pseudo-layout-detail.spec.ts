import type { Locator, Page } from '@playwright/test'
import { openAuditPage, settleAuditLayout } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { pseudoLayoutViewportTag } from '../layout-shards.ts'
import { pseudoLayoutViewports } from '../pseudo-layout-matrix.ts'
import { pseudoLocales, setPseudoLocale } from '../pseudo-locale.ts'

// Headless Chrome has no system keyboard. Give the app the same geometry and
// resize event as a keyboard that shrinks the visual viewport only.
function simulateKeyboard(page: Page, height: number | null) {
  return page.evaluate((visibleHeight) => {
    const viewport = window.visualViewport
    if (!viewport) throw new Error('Visual viewport is required')
    if (visibleHeight === null) Reflect.deleteProperty(viewport, 'height')
    else Object.defineProperty(viewport, 'height', { configurable: true, value: visibleHeight })
    viewport.dispatchEvent(new Event('resize'))
  }, height)
}

async function expectVisibleInViewport(control: Locator) {
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const viewport = window.visualViewport
        const viewportTop = viewport?.offsetTop ?? 0
        const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight)
        const { top, bottom, left, width, height } = element.getBoundingClientRect()
        const center = document.elementFromPoint(left + width / 2, top + height / 2)
        return {
          top,
          bottom,
          viewportTop,
          viewportBottom,
          fits: top >= viewportTop - 1 && bottom <= viewportBottom + 1,
          hittable: element.contains(center),
        }
      }),
    )
    .toMatchObject({ fits: true, hittable: true })
}

for (const viewport of pseudoLayoutViewports.filter(({ width }) => width <= 390)) {
  test.describe(`detail actions at ${viewport.width}px`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true, colorScheme: 'light', pseudoAudit: true })

    for (const id of ['booking-form', 'routing-continuation-details'] as const) {
      test(`${id} keeps actions in flow and focused controls clear of the keyboard`, {
        tag: pseudoLayoutViewportTag(viewport.width),
      }, async ({ page, app }) => {
        await openAuditPage(page, app, id)
        const form = page.locator('.booking-form')
        const actions = form.locator('.booking-form-actions')
        const confirm = actions.getByRole('button')
        const name = form.locator('[data-field="name"]')
        const email = form.locator('[data-field="email"]')
        const footer = page.locator('.public footer')

        for (const locale of pseudoLocales) {
          await test.step(locale, async () => {
            await setPseudoLocale(page, locale)
            await expect(confirm).toContainText('[!!')
            await expect(actions).toHaveCSS('position', 'static')
            await confirm.scrollIntoViewIfNeeded()
            await expectVisibleInViewport(confirm)

            await page.setViewportSize({ width: viewport.width, height: 220 })
            await expect(actions).toHaveCSS('position', 'static')
            await confirm.blur()
            await confirm.focus()
            await expectVisibleInViewport(confirm)
            await page.setViewportSize(viewport)
            await expect(actions).toHaveCSS('position', 'static')

            await name.focus()
            await page.keyboard.press('Tab')
            await expect(email).toBeFocused()
            await expectVisibleInViewport(email)

            await simulateKeyboard(page, 390)
            await expect(actions).toHaveCSS('position', 'static')
            await expectVisibleInViewport(email)
            await confirm.focus()
            await expectVisibleInViewport(confirm)
            await email.focus()

            await simulateKeyboard(page, 225)
            await expect(actions).toHaveCSS('position', 'static')
            await expect(email).toBeFocused()
            await expectVisibleInViewport(email)

            const remainingControls =
              id === 'routing-continuation-details'
                ? [form.locator('textarea'), form.locator('.guests button'), confirm]
                : [confirm]
            for (const control of remainingControls) {
              await page.keyboard.press('Tab')
              await expect(control).toBeFocused()
              await expectVisibleInViewport(control)
            }
            // Let the focus-reveal frame from the final Tab finish before scrolling independently.
            await page.evaluate(settleAuditLayout)
            await page.evaluate(() =>
              window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }),
            )
            await expectVisibleInViewport(footer)

            await simulateKeyboard(page, null)
            await expect(actions).toHaveCSS('position', 'static')
            await confirm.scrollIntoViewIfNeeded()
            await expectVisibleInViewport(confirm)
          })
        }
      })
    }
  })
}
