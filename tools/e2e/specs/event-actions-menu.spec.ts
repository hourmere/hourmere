import type { Page } from '@playwright/test'
import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { expect, test, waitUntilAtRest } from '../fixtures.ts'

test('pressing More again closes the menu even if its ancestor takes focus', async ({
  page,
  app,
  isMobile,
}) => {
  await app.auditSignIn(true, 'en')
  await page.goto(`${app.url}/app/event-types`)
  const trigger = page.locator('.action-menu-trigger').first()
  const press = () => (isMobile ? trigger.tap() : trigger.click())
  await press()
  await expect(page.getByRole('menuitem').first()).toBeFocused()
  // Redirect Chromium's default button focus during the real mouse or touch press.
  await trigger.evaluate((button) => {
    button.addEventListener(
      'mousedown',
      (event) => {
        event.preventDefault()
        button.closest('main')?.focus({ preventScroll: true })
      },
      { once: true },
    )
  })
  await press()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('main')).toBeFocused()
  await press()
  await expect(page.getByRole('menu')).toBeVisible()
  await press()
  await expect(page.getByRole('menu')).toBeHidden()
})

// The content's own left gutter: from tablet width the window's left edge is the sidebar.
const gutter = (page: Page) =>
  page.locator('main').evaluate((main) => main.getBoundingClientRect().left + 8)

// Drag down on the page gutter, away from both the menu and the trigger.
async function swipeFromEnd(page: Page) {
  const before = await page.evaluate(() => scrollY)
  const x = await gutter(page)
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y: 200 }],
    })
    for (const y of [230, 270, 310]) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y }],
      })
    }
    // Rest before lifting: leftover momentum would keep scrolling into the next window size.
    await page.waitForTimeout(150)
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: 310 }],
    })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await session.detach()
  }
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(before)
}

for (const locale of ['en', 'zh-CN'] as const) {
  test(`last event type keeps all actions in view in ${locale}`, async ({
    page,
    app,
    isMobile,
  }) => {
    await app.auditSignIn(true, locale)
    const url = `${app.url}/api/v1/event-types`
    const response = await page.request.get(url)
    expect(response.status()).toBe(200)
    const { data } = (await response.json()) as { data: components['schemas']['EventType'][] }
    const source = data[0]
    if (!source) throw new Error('Missing personal event type')
    // Enough real rows to overflow every window used below.
    for (let i = data.length; i < 10; i++) {
      const copy = await page.request.post(`${url}/${source.id}/duplicate`, {
        headers: { Origin: app.url, 'X-Expected-Organization-Id': source.organizationId },
        data: {},
      })
      expect(copy.status()).toBe(201)
    }
    await page.goto(`${app.url}/app/event-types`)
    const list = page.locator('.row-list')
    await expect(list.locator('.badge-success')).toHaveCount(10)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await page.evaluate(() => document.fonts.ready)
    const trigger = list.locator('.action-menu-trigger').last()
    const menu = page.getByRole('menu')
    const items = menu.getByRole('menuitem')
    const sizes = isMobile
      ? [
          { width: 390, height: 844 },
          // Shorter than a tablet in portrait: ten compact rows no longer fill 1180px.
          { width: 820, height: 700 },
        ]
      : [{ width: 1280, height: 1000 }]
    for (const viewport of sizes) {
      await page.setViewportSize(viewport)
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
      await waitUntilAtRest(trigger)
      const size = `${viewport.width}px`
      const end = await trigger.evaluate((node) => ({
        scrolled: scrollY > 0,
        remaining: document.documentElement.scrollHeight - innerHeight - scrollY,
        clearance: innerHeight - node.getBoundingClientRect().bottom,
      }))
      expect(end.scrolled, size).toBe(true)
      expect(end.remaining, size).toBeLessThanOrEqual(1)
      expect(end.clearance, size).toBeGreaterThanOrEqual(0)
      expect(end.clearance, size).toBeLessThan(3 * 44)
      if (isMobile) await trigger.tap()
      else await trigger.click()
      await expect(items).toHaveCount(3)
      await waitUntilAtRest(menu)
      // Safari once sized the menu to its 44px trigger and broke each label per character.
      const wrapped = await items.evaluateAll(
        (buttons) =>
          buttons.filter((button) => {
            const range = document.createRange()
            range.selectNodeContents(button)
            const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)))
            return lines.size > 1 || getComputedStyle(button).whiteSpace !== 'nowrap'
          }).length,
      )
      expect(wrapped, `${size} menu labels stay on one line`).toBe(0)
      const bounds = await items.evaluateAll((buttons) => {
        const root = document.documentElement
        const view = window.visualViewport
        const left = view?.offsetLeft ?? 0
        const top = view?.offsetTop ?? 0
        const right = left + (view?.width ?? innerWidth)
        const bottom = top + (view?.height ?? innerHeight)
        const reserve = 4 * Number.parseFloat(getComputedStyle(root).fontSize)
        return {
          overflow: root.scrollWidth - root.clientWidth,
          reserve,
          items: buttons.map((button) => {
            const rect = button.getBoundingClientRect()
            // Hit-test both ends to catch clipping by the card or table container.
            const x = rect.left + rect.width / 2
            return {
              inView: rect.left >= left && rect.right <= right && rect.top >= top,
              clearance: bottom - rect.bottom,
              exposed: [rect.top + 1, rect.bottom - 1].every((y) =>
                button.contains(document.elementFromPoint(x, y)),
              ),
            }
          }),
        }
      })
      expect.soft(bounds.overflow, size).toBeLessThanOrEqual(0)
      for (const [index, item] of bounds.items.entries()) {
        const label = `${size} action ${index + 1}`
        expect.soft(item.inView, label).toBe(true)
        expect.soft(item.clearance, label).toBeGreaterThanOrEqual(bounds.reserve)
        expect.soft(item.exposed, label).toBe(true)
      }
      if (isMobile) {
        await swipeFromEnd(page)
        await waitUntilAtRest(trigger)
        expect.soft(await trigger.getAttribute('aria-expanded'), size).toBe('true')
        expect.soft(await menu.isVisible(), size).toBe(true)
        await page.touchscreen.tap(await gutter(page), 200)
      } else {
        await page.mouse.move(await gutter(page), 200)
        await page.mouse.down()
        await expect(menu).toBeHidden()
        await page.mouse.up()
      }
      await expect(trigger).toHaveAttribute('aria-expanded', 'false')
      await expect(menu).toBeHidden()
      if (!isMobile) {
        // A keyboard user can scroll the focused button away before opening the menu.
        await trigger.focus()
        await page.evaluate(() => scrollTo(0, 0))
        await expect(trigger).not.toBeInViewport()
        await page.keyboard.press('ArrowUp')
        await expect(items.last()).toBeFocused()
        await expect(menu).toBeInViewport({ ratio: 1 })
        await page.keyboard.press('Escape')
        await expect(trigger).toBeFocused()
      }
    }
  })
}
