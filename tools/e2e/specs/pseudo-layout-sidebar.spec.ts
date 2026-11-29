import { openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { focusedMeasurement } from '../layout.ts'
import { measurePseudoLayout } from '../pseudo-layout.ts'
import { pseudoLocales, setPseudoLocale } from '../pseudo-locale.ts'

const viewports = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 720 },
] as const

for (const viewport of viewports) {
  test.describe(`navigation and time zones at ${viewport.width}px`, () => {
    test.use({
      viewport,
      isMobile: viewport.width <= 390,
      hasTouch: viewport.width <= 390,
      colorScheme: 'light',
      pseudoAudit: true,
    })

    test('keeps navigation clipping separate from account and time-zone controls', async ({
      page,
      app,
    }) => {
      await openAuditPage(page, app, 'event-types')
      const compactToggle = page.locator('.navigation-toggle')
      const disclosure = page.locator('.sidebar-inner')
      const nav = page.locator('.sidenav')
      const account = page.locator('.account-toggle')
      const accountPanel = page.locator('.account-panel')

      for (const locale of pseudoLocales) {
        await test.step(`${locale} navigation`, async () => {
          await setPseudoLocale(page, locale)
          // Also exercise the compact disclosure when the admin mobile menu lands.
          const compact = await compactToggle.isVisible()
          if (compact) {
            await expect(disclosure).toBeHidden()
            await compactToggle.press('Enter')
            await expect(nav.getByRole('link').first()).toBeFocused()
            expect(
              await disclosure.evaluate((panel) => {
                const main = document.querySelector('main')
                return Boolean(
                  main && panel.getBoundingClientRect().bottom <= main.getBoundingClientRect().top,
                )
              }),
            ).toBe(true)
          }
          await expect(accountPanel).toBeHidden()

          if (viewport.width === 1280) {
            expect(
              await nav.evaluate((nav) => {
                const account = nav.nextElementSibling
                return (
                  nav.scrollHeight > nav.clientHeight &&
                  account?.getBoundingClientRect().top === nav.getBoundingClientRect().bottom
                )
              }),
            ).toBe(true)
            const findings = await page.evaluate(measurePseudoLayout, viewport.width)
            expect(findings.filter(({ code }) => code === 'overlap')).toEqual([])
            await nav.getByRole('link').last().focus()
            expect((await page.evaluate(focusedMeasurement)).finding).toBeUndefined()
          }

          await account.press('Enter')
          await expect(accountPanel).toBeVisible()
          await page.keyboard.press('Tab')
          await expect(accountPanel.getByRole('combobox')).toBeFocused()
          expect((await page.evaluate(focusedMeasurement)).finding).toBeUndefined()
          await page.keyboard.press('Escape')
          await expect(accountPanel).toBeHidden()
          await expect(account).toBeFocused()
          if (compact) {
            await page.keyboard.press('Escape')
            await expect(disclosure).toBeHidden()
            await expect(compactToggle).toBeFocused()
          }
        })
      }

      await openAuditPage(page, app, 'booking-time-zone')
      const toggle = page.locator('.tz-toggle')
      const panel = page.locator('.tz-panel')
      const search = panel.getByRole('combobox')
      const options = panel.getByRole('listbox')

      for (const locale of pseudoLocales) {
        await test.step(`${locale} time-zone picker`, async () => {
          await setPseudoLocale(page, locale)
          if (!(await panel.isVisible())) await toggle.press('Enter')
          await expect(search).toBeFocused()
          expect(await options.evaluate((list) => list.scrollHeight)).toBeGreaterThan(
            await options.evaluate((list) => list.clientHeight),
          )
          const findings = await page.evaluate(measurePseudoLayout, viewport.width)
          expect(findings.filter(({ code }) => code === 'overlap')).toEqual([])
          await search.press('Escape')
          await expect(panel).toBeHidden()
          await expect(toggle).toBeFocused()
        })
      }
    })
  })
}
