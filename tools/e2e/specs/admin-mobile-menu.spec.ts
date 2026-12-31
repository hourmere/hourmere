import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { axeTags } from '../a11y.ts'
import { accountMenuButton, accountMenuPanel } from '../account-menu.ts'
import { adminMenuButton } from '../admin-menu.ts'
import { openAuditPage } from '../audit-pages.ts'
import { expect, test, waitUntilAtRest } from '../fixtures.ts'
import { focusedMeasurement } from '../layout.ts'

test.use({ uiAudit: true })
test.skip(({ isMobile }) => !isMobile, 'Uses a touch context at each compact width')

/** Swipes over the drawer's navigation, beside the open disclosure. */
async function swipeOutside(page: Page, disclosure: Locator, startY: number) {
  const point = { x: 160, y: startY }
  expect(
    await disclosure.evaluate(
      (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
      point,
    ),
  ).toBe(false)
  const navigation = page.getByRole('navigation', { name: /^(Main|主导航)$/ })
  const before = await navigation.evaluate((element) => {
    element.scrollTop = 0
    return { scrollTop: element.scrollTop, page: scrollY }
  })
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    for (const y of [startY - 30, startY - 70, startY - 110]) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: point.x, y }],
      })
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await session.detach()
  }
  await expect
    .poll(() => navigation.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(before.scrollTop)
  expect(await page.evaluate(() => scrollY)).toBe(before.page)
}

async function expectAboveToolbar(controls: Locator) {
  await waitUntilAtRest(controls.last())
  const clearances = await controls.evaluateAll((elements) => {
    const viewport = window.visualViewport
    const top = viewport?.offsetTop ?? 0
    const left = viewport?.offsetLeft ?? 0
    const right = left + (viewport?.width ?? innerWidth)
    // Reserve 4rem even on devices with no bottom safe area. Scroll offsets round to pixels.
    const bottom =
      top +
      (viewport?.height ?? innerHeight) -
      4 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    return elements.map((element) => {
      const rect = element.getBoundingClientRect()
      return Math.min(rect.top - top, rect.left - left, right - rect.right, bottom - rect.bottom)
    })
  })
  for (const clearance of clearances) expect.soft(clearance).toBeGreaterThanOrEqual(-1)
}

for (const locale of ['en-US', 'zh-CN'] as const) {
  test(`integration links stay reachable across swipes and menu switches in ${locale}`, async ({
    page,
    app,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    // Team navigation has more links above Integrations than a personal space.
    await openAuditPage(page, app, 'team-bookings', { locale })
    const navigation = adminMenuButton(page)
    const group = page.getByRole('region', { name: /^(Integrations|集成)$/ })
    const toggle = group.getByRole('button')
    const links = group.getByRole('link')
    const account = accountMenuButton(page)
    await navigation.tap()
    await toggle.tap()
    await expect(links).toHaveCount(4)
    await expectAboveToolbar(links)
    await swipeOutside(page, group, 450)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(links).toHaveCount(4)

    await navigation.tap()
    await expect(group).toBeHidden()
    await navigation.tap()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(links).toHaveCount(0)
    await toggle.tap()
    await expectAboveToolbar(links)
    await account.tap()
    await expect(account).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expectAboveToolbar(
      accountMenuPanel(page).getByRole('button', { name: /^(Sign out|退出登录)$/ }),
    )
    await toggle.tap()
    await expect(account).toHaveAttribute('aria-expanded', 'false')
    await expect(links).toHaveCount(4)
    await expectAboveToolbar(links)
  })
}

test('the open account menu never covers a destination in the drawer', async ({ page, app }) => {
  for (const height of [844, 667, 480, 256]) {
    await page.setViewportSize({ width: 390, height })
    await openAuditPage(page, app, 'team-bookings')
    await adminMenuButton(page).tap()
    await accountMenuButton(page).tap()
    const panel = accountMenuPanel(page)
    await expect(panel).toBeVisible()
    const nav = page.getByRole('navigation', { name: 'Main', exact: true })
    const controls = nav.locator('a:visible, button:visible')
    // Eleven team destinations and the Integrations toggle.
    await expect(controls).toHaveCount(12)
    for (const control of await controls.all()) {
      await control.scrollIntoViewIfNeeded()
      const hit = await control.evaluate((element) => {
        const { left, top, width, height } = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(left + width / 2, top + height / 2))
      })
      expect(hit, `${await control.textContent()} at ${height}px`).toBe(true)
    }
    await expect(panel).toBeVisible()
  }
})

test('opening the account menu reveals Sign out and a swipe keeps it open', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 390, height: 520 })
  await openAuditPage(page, app, 'event-types')
  await adminMenuButton(page).tap()
  const account = accountMenuButton(page)
  await account.tap()
  const panel = accountMenuPanel(page)
  const signOut = panel.getByRole('button', { name: 'Sign out' })
  await waitUntilAtRest(signOut)
  const bounds = await signOut.evaluate((button) => {
    const viewport = window.visualViewport
    const top = viewport?.offsetTop ?? 0
    const bottom = top + (viewport?.height ?? innerHeight)
    const rect = button.closest('section')?.getBoundingClientRect()
    if (!rect) throw new Error('Missing account panel')
    return {
      panelTop: rect.top - top,
      panelClearance: bottom - rect.bottom,
      signOutClearance: bottom - button.getBoundingClientRect().bottom,
    }
  })
  expect.soft(bounds.panelTop).toBeGreaterThanOrEqual(0)
  expect.soft(bounds.panelClearance).toBeGreaterThanOrEqual(44)
  expect.soft(bounds.signOutClearance).toBeGreaterThanOrEqual(0)

  await swipeOutside(page, panel, 180)
  await expect(account).toHaveAttribute('aria-expanded', 'true')
  await expect(panel).toBeVisible()
})

test('the account menu stays usable and keeps focus in the drawer on a short screen', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await openAuditPage(page, app, 'admin-account-menu')
  const account = accountMenuButton(page)
  const panel = accountMenuPanel(page)
  await expect(account).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('link', { name: 'Personal settings' })).toBeFocused()
  await expect(panel.getByRole('link', { name: 'Personal settings' })).toBeInViewport()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('combobox', { name: 'Interface language' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: 'Sign out' })).toBeFocused()
  await expect(panel.getByRole('button', { name: 'Sign out' })).toBeInViewport()
  await page.keyboard.press('Tab')
  await expect(account).toHaveAttribute('aria-expanded', 'false')
  await expect(adminMenuButton(page)).toBeFocused()
  await expect(adminMenuButton(page)).toBeInViewport()
  expect((await page.evaluate(focusedMeasurement)).finding).toBeUndefined()
})

for (const [width, height, locale, theme, direction] of [
  [320, 568, 'en-US', 'light', 'ltr'],
  [390, 844, 'zh-CN', 'dark', 'ltr'],
  [759, 1024, 'en-US', 'dark', 'rtl'],
] as const) {
  test(`admin mobile menu at ${width}px supports keyboard, touch and axe`, async ({
    page,
    app,
  }) => {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
    await openAuditPage(page, app, 'event-types', { locale })
    await page.evaluate((dir) => {
      document.documentElement.dir = dir
    }, direction)
    const zh = locale === 'zh-CN'
    const trigger = adminMenuButton(page)
    const nav = page.getByRole('navigation', { name: zh ? '主导航' : 'Main', exact: true })
    const first = nav.getByRole('link', { name: zh ? '活动类型' : 'Event types', exact: true })
    const availability = nav.getByRole('link', {
      name: zh ? '可预约时间' : 'Availability',
      exact: true,
    })
    const bookings = nav.getByRole('link', { name: zh ? '我的预约' : 'My bookings', exact: true })
    const account = accountMenuButton(page)
    const main = page.getByRole('main')

    await expect(trigger).toBeVisible()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toHaveAttribute('aria-controls', /\S+/)
    const panel = page.locator(
      `[id=${JSON.stringify(await trigger.getAttribute('aria-controls'))}]`,
    )
    await expect(panel).toHaveCount(1)
    await expect(panel).toBeHidden()
    await expect(nav).toHaveCount(0)
    await expect(main).toBeVisible()

    await trigger.press('Enter')
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('navigation')).toBeVisible()
    await expect(first).toBeFocused()
    await expect(panel).toHaveCSS('direction', direction)
    expect((await page.evaluate(focusedMeasurement)).finding).toBeUndefined()

    const liveControls = await panel.locator('a:visible, button:visible').all()
    for (const control of [trigger, ...liveControls]) {
      const bounds = await control.boundingBox()
      if (!bounds) throw new Error('Navigation control must have visible bounds')
      expect(bounds.width).toBeGreaterThanOrEqual(44)
      expect(bounds.height).toBeGreaterThanOrEqual(44)
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(
      await panel.evaluate((element) =>
        element
          .getAnimations({ subtree: true })
          .every((animation) => animation.playState !== 'running'),
      ),
    ).toBe(true)
    const scan = await new AxeBuilder({ page }).include('.sidebar').withTags(axeTags).analyze()
    expect(scan.violations.map(({ id, impact }) => ({ id, impact }))).toEqual([])

    await page.keyboard.press('Shift+Tab')
    await expect(trigger).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(first).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(availability).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(panel).toBeHidden()

    await trigger.tap()
    await expect(first).toBeFocused()
    await account.focus()
    await page.keyboard.press('Tab')
    await expect(trigger).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(account).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    // The page behind is covered, so a tap on it only closes the drawer.
    await page.touchscreen.tap(direction === 'rtl' ? 8 : width - 8, height / 2)
    await expect(trigger).toBeFocused()
    await expect(panel).toBeHidden()
    await expect(page).toHaveURL(/\/app\/event-types$/)
    await trigger.tap()
    await expect(first).toBeFocused()
    await trigger.tap()
    await expect(trigger).toBeFocused()
    await expect(panel).toBeHidden()

    await trigger.tap()
    await first.press('Enter')
    await expect(trigger).toBeFocused()
    await expect(panel).toBeHidden()
    await trigger.tap()
    await bookings.tap()
    await expect(page).toHaveURL(/\/app\/bookings$/)
    await expect(main).toBeFocused()
    await expect(panel).toBeHidden()
    await expect(
      main.getByRole('heading', { name: zh ? '预约' : 'Bookings', exact: true }),
    ).toBeInViewport()

    await trigger.tap()
    await expect(first).toBeFocused()
    await page.setViewportSize({ width: 760, height })
    await expect(trigger).toBeHidden()
    await expect(nav).toBeVisible()
    await expect(first).toBeFocused()
    await page.setViewportSize({ width, height })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()
    await expect(panel).toBeHidden()
  })
}
