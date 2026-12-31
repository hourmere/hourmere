import { expect, type Locator } from '@playwright/test'

/** The "…" button in one record's row. */
export const rowMenuTrigger = (row: Locator) =>
  row.getByRole('button', { name: /^More actions for |的更多操作$/u })

/** Opens the row's menu by keyboard and returns it. */
export async function openRowMenu(row: Locator): Promise<Locator> {
  await rowMenuTrigger(row).press('ArrowDown')
  const menu = row.getByRole('menu')
  await expect(menu).toBeVisible()
  return menu
}

/** Runs one of the row's menu actions by keyboard. */
export async function chooseRowAction(row: Locator, name: string | RegExp) {
  const menu = await openRowMenu(row)
  await menu.getByRole('menuitem', { name, exact: true }).press('Enter')
}

/** The accessible names of the row's menu actions; leaves the menu closed. */
export async function rowActionNames(row: Locator): Promise<string[]> {
  const items = (await openRowMenu(row)).getByRole('menuitem')
  const names = await items.evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute('aria-label') ?? node.textContent),
  )
  await row.page().keyboard.press('Escape')
  await expect(rowMenuTrigger(row)).toBeFocused()
  return names
}
