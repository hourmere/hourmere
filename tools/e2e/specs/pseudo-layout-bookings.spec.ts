import { openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { pseudoLayoutViewportTag } from '../layout-shards.ts'
import { measurePseudoLayout } from '../pseudo-layout.ts'
import { pseudoLayoutViewports } from '../pseudo-layout-matrix.ts'
import { pseudoLocales, setPseudoLocale } from '../pseudo-locale.ts'

for (const viewport of pseudoLayoutViewports) {
  test.describe(`booking CSV at ${viewport.width}px`, () => {
    test.use({
      viewport,
      isMobile: viewport.width <= 390,
      hasTouch: viewport.width <= 390,
      pseudoAudit: true,
    })

    test('ignores collapsed text and measures the visible export controls', {
      tag: pseudoLayoutViewportTag(viewport.width),
    }, async ({ page, app }) => {
      await openAuditPage(page, app, 'bookings')
      const panel = page.locator('.booking-export')
      const trigger = panel.locator('summary')
      const content = panel.locator(':scope > .stack')
      const overlaps = async () =>
        (await page.evaluate(measurePseudoLayout, viewport.width))
          .filter(({ code }) => code === 'overlap')
          .map(({ selector }) => selector)
          .sort()

      for (const locale of pseudoLocales) {
        await test.step(locale, async () => {
          await expect(trigger).toBeVisible()
          await setPseudoLocale(page, locale)
          await expect(content).toBeHidden()
          const collapsed = await overlaps()
          await content.evaluate((element) => element.setAttribute('hidden', ''))
          expect(await overlaps()).toEqual(collapsed)
          await content.evaluate((element) => element.removeAttribute('hidden'))

          await trigger.press('Enter')
          const action = panel.getByRole('button')
          await expect(action).toBeVisible()
          await action.evaluate((button) => button.classList.add('csv-export-visible'))
          expect(await overlaps()).not.toContain('button.button.csv-export-visible')
          // Introduce a painted intersection with the real action while the disclosure is open.
          await action.evaluate((button) => {
            const overlap = document.createElement('div')
            overlap.className = 'csv-overlap-control'
            const range = document.createRange()
            range.selectNodeContents(button)
            const label = range.getClientRects().item(0)
            if (!label) throw new Error('Expanded export action has no painted label')
            overlap.textContent = '[!! Pàïñţèđ övèŕľàý !!]'
            overlap.dir = document.documentElement.dir
            Object.assign(overlap.style, {
              position: 'absolute',
              zIndex: '1',
              left: `${label.left + window.scrollX}px`,
              top: `${label.top + window.scrollY}px`,
            })
            document.body.append(overlap)
          })
          expect(await overlaps()).toEqual(
            expect.arrayContaining(['div.csv-overlap-control', 'button.button.csv-export-visible']),
          )
          await page.locator('.csv-overlap-control').evaluate((element) => element.remove())
          await action.evaluate((button) => button.classList.remove('csv-export-visible'))
          await trigger.press('Enter')
          await expect(content).toBeHidden()
        })
      }
    })
  })
}
