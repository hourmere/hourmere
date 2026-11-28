import type { Page } from '@playwright/test'

export function adminMenuButton(page: Page) {
  return page.getByRole('button', { name: /^(Navigation menu|导航菜单)$/ })
}

export async function openAdminNavigation(page: Page) {
  const trigger = adminMenuButton(page)
  const nav = page.getByRole('navigation', { name: /^(Main|主导航)$/ })
  await trigger.or(nav).first().waitFor()
  if ((await trigger.isVisible()) && (await trigger.getAttribute('aria-expanded')) === 'false') {
    await trigger.click()
    return true
  }
  return false
}
