import AxeBuilder from '@axe-core/playwright'
import { axeTags } from '../a11y.ts'
import { accountMenuButton, accountMenuPanel } from '../account-menu.ts'
import { adminMenuButton } from '../admin-menu.ts'
import { openAuditPage } from '../audit-pages.ts'
import { expect, test, waitUntilAtRest } from '../fixtures.ts'
import { focusedMeasurement } from '../layout.ts'

test.use({ uiAudit: true })
test.skip(({ isMobile }) => !isMobile, 'Uses a touch context at each compact width')

test('opening the account menu reveals Sign out and a swipe keeps it open', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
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

  // Start outside the account panel, where a swipe and a tap share the same pointerdown.
  const before = await page.evaluate(() => scrollY)
  const session = await page.context().newCDPSession(page)
  try {
    const point = { x: 160, y: 450 }
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    for (const y of [420, 380, 340]) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: point.x, y }],
      })
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await session.detach()
  }
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before)
  await expect(account).toHaveAttribute('aria-expanded', 'true')
  await expect(panel).toBeVisible()
})

test('tabbing out of the account menu reveals the focused link on a short screen', async ({
  page,
  app,
}) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await openAuditPage(page, app, 'admin-account-menu')
  const account = accountMenuButton(page)
  const panel = accountMenuPanel(page)
  await expect(account).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('combobox', { name: 'Interface language' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: 'Sign out' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(account).toHaveAttribute('aria-expanded', 'false')
  const createEvent = page.getByRole('link', { name: 'New event type', exact: true })
  await expect(createEvent).toBeFocused()
  await expect(createEvent).toBeInViewport()
  expect((await page.evaluate(focusedMeasurement)).finding).toBeUndefined()
})

for (const [width, height, locale, theme, direction] of [
  [320, 568, 'en-US', 'light', 'ltr'],
  [390, 844, 'zh-CN', 'dark', 'ltr'],
  [768, 1024, 'en-US', 'dark', 'rtl'],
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
    const bookings = nav.getByRole('link', { name: zh ? '预约' : 'Bookings', exact: true })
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
    await expect
      .poll(() => main.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true)
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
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
    await page.setViewportSize({ width: 960, height })
    await expect(trigger).toBeHidden()
    await expect(nav).toBeVisible()
    await expect(first).toBeFocused()
    await page.setViewportSize({ width, height })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()
    await expect(panel).toBeHidden()
  })
}
