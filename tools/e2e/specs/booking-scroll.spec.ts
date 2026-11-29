import type { Locator } from '@playwright/test'
import { expect, test, waitUntilAtRest } from '../fixtures.ts'

async function expectScrollLanding(heading: Locator) {
  const geometry = await heading.evaluate((element) => {
    const root = document.documentElement
    const top = element.getBoundingClientRect().top
    const margin = Number.parseFloat(getComputedStyle(element).scrollMarginTop)
    const documentTop = top + window.scrollY
    const maxScroll = root.scrollHeight - root.clientHeight
    // A short form can reach the bottom of the page before it reaches its margin.
    const reachableTop = Math.min(documentTop, Math.max(margin, documentTop - maxScroll))
    return { top, margin, reachableTop, maxScroll }
  })
  expect(geometry.margin).toBe(24)
  expect(geometry.maxScroll).toBeGreaterThan(0)
  expect(Math.abs(geometry.top - geometry.reachableTop), JSON.stringify(geometry)).toBeLessThan(2)
}

test('public booking scroll follows the heading margin after choosing a date and time', async ({
  page,
  app,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const viewports =
    testInfo.project.name === 'mobile'
      ? [{ width: 320, height: 400 }]
      : [
          { width: 768, height: 500 },
          { width: 1280, height: 360 },
        ]
  for (const viewport of viewports) {
    await test.step(`${viewport.width}px wide`, async () => {
      await page.setViewportSize(viewport)
      await page.goto(app.url + app.personalPath)
      await expect(page.locator('.calendar-grid[aria-busy="true"]')).toHaveCount(0)
      // Use a future month so the selected day has a full set of slots at any run time.
      await page.getByRole('button', { name: 'Next month', exact: true }).click()
      await page.locator('button.day-available').first().click()
      const slot = page.locator('.slots button').first()
      await waitUntilAtRest(slot, page)
      if (viewport.width === 320) await expectScrollLanding(page.locator('.slots-day'))

      await slot.click()
      const details = page.getByRole('heading', { name: 'Your details' })
      await expect(details).toBeFocused()
      await waitUntilAtRest(details, page)
      await expectScrollLanding(details)
      await page.keyboard.press('Tab')
      await expect(page.getByRole('textbox', { name: 'Your name', exact: true })).toBeFocused()
    })
  }
})
