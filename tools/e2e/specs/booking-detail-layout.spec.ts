import type { Page } from '@playwright/test'
import { openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { ROW_WIDTHS } from '../record-rows.ts'
import { widenText } from '../wide-text.ts'

test.use({ uiAudit: true })

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
})

/** What is wrong with the open detail as drawn now; empty when all is well. */
function panelProblems(): string[] {
  const problems: string[] = []
  const root = document.documentElement
  if (root.scrollWidth > root.clientWidth)
    problems.push(`the page scrolls sideways: ${root.scrollWidth} > ${root.clientWidth}`)
  const panel = document.querySelector('.booking-detail-panel') as HTMLElement
  const box = panel.getBoundingClientRect()
  const content = (document.querySelector('.layout-content') as HTMLElement).getBoundingClientRect()
  if (box.left < content.left - 0.5 || box.right > content.right + 0.5)
    problems.push(`the detail (${box.left}–${box.right}) leaves the content area`)
  if (panel.scrollWidth > panel.clientWidth) problems.push('the detail scrolls sideways')
  const sidebar = (document.querySelector('.sidebar') as HTMLElement).getBoundingClientRect()
  if (
    box.left < sidebar.right - 0.5 &&
    box.right > sidebar.left + 0.5 &&
    box.top < sidebar.bottom - 0.5 &&
    box.bottom > sidebar.top + 0.5
  )
    problems.push('the detail covers the sidebar')
  const pieces = [...panel.querySelectorAll('.date-time > span, .when time')]
  if (!pieces.length && panel.querySelector('.team-booking-detail'))
    problems.push('no date or time is shown')
  for (const piece of pieces) {
    const range = document.createRange()
    range.selectNodeContents(piece)
    if (new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1)
      problems.push(`"${piece.textContent}" is broken`)
  }
  const titles = [...panel.querySelectorAll('h1')]
  if (titles.length !== 1) problems.push(`${titles.length} titles`)
  return problems
}

async function expectPanelFits(page: Page, label: string) {
  // The overlay slides in; measure it at rest.
  await page.locator('.booking-detail-panel').evaluate(async (panel) => {
    await Promise.all(panel.getAnimations().map((animation) => animation.finished))
  })
  expect(await page.evaluate(panelProblems), label).toEqual([])
}

for (const locale of ['en-US', 'zh-CN'] as const)
  for (const list of ['team-bookings', 'bookings'] as const)
    test(`a detail opened from ${list} stays beside the navigation ${locale}`, async ({
      page,
      app,
    }) => {
      const chinese = locale === 'zh-CN'
      await openAuditPage(page, app, list, { locale })
      const listTitle = await page.title()
      const opener = page.locator('.row-name').first()
      for (const width of [...ROW_WIDTHS, 760, 1099, 1100, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await opener.click()
        const panel = page.locator('.booking-detail-panel')
        await expect(panel.locator('.details').first()).toBeVisible()
        await expect(panel.locator('h1')).not.toHaveText(chinese ? '预约' : 'Booking')
        await expect(page).toHaveTitle(chinese ? '预约 · Hourmere' : 'Booking · Hourmere')
        await expectPanelFits(page, `${width}px`)
        // From here the list keeps a strip beside the detail; below, the detail replaces it.
        if (width >= 1100) await expect(panel).toHaveAttribute('role', 'dialog')
        else await expect(opener).toBeHidden()
        await panel.getByRole('button', { name: chinese ? '关闭详情' : 'Close details' }).click()
        await expect(panel).toHaveCount(0)
        await expect(page).toHaveTitle(listTitle)
        await expect(opener).toBeFocused()
      }
      await widenText(page)
      for (const width of ROW_WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await opener.click()
        await expect(page.locator('.booking-detail-panel .details').first()).toBeVisible()
        await expectPanelFits(page, `${width}px in wide text`)
        await page.keyboard.press('Escape')
        await expect(page.locator('.booking-detail-panel')).toHaveCount(0)
      }
    })
