import { openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'

const widths = [768, 1280]

function luminance(color: string) {
  const channels = color.match(/\d+/g)?.map((part) => {
    const value = Number(part) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  if (channels?.length !== 3) throw new Error('Expected an opaque RGB color')
  const [red = 0, green = 0, blue = 0] = channels
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function contrast(a: string, b: string) {
  const first = luminance(a) + 0.05
  const second = luminance(b) + 0.05
  return Math.max(first, second) / Math.min(first, second)
}

test.use({ uiAudit: true })

test('loading navigation pills stay visible in the sidebar and leave phones the top bar only', async ({
  app,
  page,
}) => {
  await app.auditSignIn(true, 'en-US')
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route('**/api/v1/me', async (route) => {
    requested.resolve()
    await release.promise
    await route.continue()
  })
  try {
    await page.goto(`${app.url}/app/event-types`)
    // The lazy route replaces its Suspense skeleton with an identical session skeleton.
    // Measure only after the session has mounted, while its request is still held.
    await requested.promise
    const nav = page.locator('.skeleton-nav')
    await page.setViewportSize({ width: 320, height: 700 })
    await expect(page.locator('.topbar .brand')).toBeVisible()
    await expect(nav).toBeHidden()
    expect((await page.locator('.sidebar').boundingBox())?.height).toBe(52)
    await page.setViewportSize({ width: 1280, height: 700 })
    await expect(nav.locator('.skeleton').first()).toBeVisible()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      for (const width of widths) {
        await page.setViewportSize({ width, height: 700 })
        const geometry = await nav.evaluate((node) => {
          const sidebar = node.closest('.sidebar')
          const pill = node.firstElementChild
          if (!sidebar || !pill) throw new Error('Navigation skeleton missing')
          const rect = node.getBoundingClientRect()
          const visible = [...node.children].filter((child) => {
            const box = child.getBoundingClientRect()
            return (
              box.width > 0 &&
              box.height > 0 &&
              box.left >= rect.left &&
              box.right <= rect.right &&
              box.top >= rect.top &&
              box.bottom <= rect.bottom
            )
          })
          const style = getComputedStyle(pill)
          return {
            direction: getComputedStyle(node).flexDirection,
            visible: visible.length,
            borderWidth: Number.parseFloat(style.borderLeftWidth),
            outline: style.borderLeftColor,
            background: getComputedStyle(sidebar).backgroundColor,
            overflows: document.documentElement.scrollWidth > window.innerWidth,
          }
        })
        const context = `${colorScheme} at ${width}px`
        expect(geometry.direction, context).toBe('column')
        expect(geometry.visible, context).toBeGreaterThanOrEqual(2)
        expect(geometry.overflows, context).toBe(false)
        expect(geometry.borderWidth, context).toBeGreaterThan(0)
        expect(contrast(geometry.outline, geometry.background), context).toBeGreaterThanOrEqual(1.3)
      }
    }
  } finally {
    release.resolve()
  }
  await expect(page.getByRole('heading', { name: 'Event types', exact: true })).toBeVisible()
})

test('success dots contrast with the card and their words stay readable', async ({ app, page }) => {
  await page.setViewportSize({ width: 1280, height: 700 })
  await openAuditPage(page, app, 'event-types')
  const badge = page.locator('.badge-success').first()
  await expect(badge).toBeVisible()
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    const colors = await badge.evaluate((node) => {
      let adjacent: Element | null = node
      while (adjacent && getComputedStyle(adjacent).backgroundColor === 'rgba(0, 0, 0, 0)')
        adjacent = adjacent.parentElement
      if (!adjacent) throw new Error('Expected a surface beside the badge')
      return {
        dot: getComputedStyle(node, '::before').borderTopColor,
        text: getComputedStyle(node).color,
        beside: getComputedStyle(adjacent).backgroundColor,
      }
    })
    expect(contrast(colors.dot, colors.beside), colorScheme).toBeGreaterThanOrEqual(3)
    expect(contrast(colors.text, colors.beside), colorScheme).toBeGreaterThanOrEqual(4.5)
  }
})

test('bottom scroll padding follows the save bar across sizes and static states', async ({
  app,
  page,
}) => {
  await openAuditPage(page, app, 'event-type-editor')
  const bar = page.locator('.sticky-form-actions')
  const root = page.locator('html')
  for (const width of widths) {
    await page.setViewportSize({ width, height: 700 })
    await expect(bar).toHaveCSS('position', 'sticky')
    await expect
      .poll(() =>
        bar.evaluate((element) => {
          const root = getComputedStyle(document.documentElement)
          return (
            Number.parseFloat(root.scrollPaddingBottom) -
            element.getBoundingClientRect().height -
            Number.parseFloat(root.getPropertyValue('--space-3'))
          )
        }),
      )
      .toBeCloseTo(0)

    // A short viewport and an oversized bar independently disable stickiness.
    await page.setViewportSize({ width, height: 500 })
    await expect(bar).toHaveCSS('position', 'static')
    await expect(root).toHaveCSS('scroll-padding-bottom', '0px')

    await page.setViewportSize({ width, height: 700 })
    await expect(bar).toHaveCSS('position', 'sticky')
    await bar.evaluate((element) => {
      element.style.minHeight = '190px'
    })
    await expect(bar).toHaveCSS('position', 'static')
    await expect(root).toHaveCSS('scroll-padding-bottom', '0px')
    await bar.evaluate((element) => {
      element.style.removeProperty('min-height')
    })
    await expect(bar).toHaveCSS('position', 'sticky')
  }
})
