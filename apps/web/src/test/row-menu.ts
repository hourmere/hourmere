import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/** The "…" button of one record's row, or of the only row on the page. */
export function rowMenuTrigger(record?: string) {
  const name = record?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') ?? '.+?'
  return screen.getByRole<HTMLButtonElement>('button', {
    name: new RegExp(`^(More actions for ${name}|${name} ?的更多操作)$`, 'u'),
  })
}

export async function openRowMenu(record?: string) {
  const trigger = rowMenuTrigger(record)
  if (trigger.getAttribute('aria-expanded') !== 'true') await userEvent.click(trigger)
  return within(screen.getByRole('menu'))
}

export async function chooseRowAction(action: string, record?: string) {
  await userEvent.click((await openRowMenu(record)).getByRole('menuitem', { name: action }))
}

/** What the row's menu offers, by accessible name; leaves the menu closed. */
export async function rowActions(record?: string) {
  const items = (await openRowMenu(record)).getAllByRole('menuitem')
  const names = items.map((item) => item.getAttribute('aria-label') ?? item.textContent)
  await userEvent.click(rowMenuTrigger(record))
  return names
}
