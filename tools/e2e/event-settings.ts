import type { Locator } from '@playwright/test'

/** Open enclosing disclosures from the outside in, using their real summaries. */
export async function revealEventSetting(field: Locator) {
  await field.waitFor({ state: 'attached' })
  for (const group of await field.locator('xpath=ancestor::details').all()) {
    if (!(await group.evaluate((element) => (element as HTMLDetailsElement).open)))
      await group.locator(':scope > summary').click()
  }
}
