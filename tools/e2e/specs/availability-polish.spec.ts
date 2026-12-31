import AxeBuilder from '@axe-core/playwright'
import { openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'

test.use({ uiAudit: true, hasTouch: true })

test('keeps schedule titles and override controls easy to tap', async ({ page, app }) => {
  await openAuditPage(page, app, 'availability-editor')
  await page.getByRole('link', { name: 'Back to availability', exact: true }).click()
  const title = page.getByRole('link', { name: 'Synthetic working hours', exact: true })
  await expect(title).toBeVisible()
  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    // To a finger the name answers over the whole height of its row, beyond its drawn text.
    await expect
      .poll(
        () =>
          title.evaluate((link) => {
            const row = link.closest('.row')?.getBoundingClientRect()
            if (!row) throw new Error('The schedule is not a list row')
            const x = link.getBoundingClientRect().left + 4
            let hits = 0
            for (let y = Math.ceil(row.top); y < row.bottom; y++)
              if (link.contains(document.elementFromPoint(x, y))) hits++
            return hits
          }),
        { message: `title target at ${width}px` },
      )
      .toBeGreaterThanOrEqual(56)
  }
  await title.tap({ position: { x: 4, y: 4 } })

  await page.getByRole('button', { name: 'Add a date override', exact: true }).click()
  const override = page.getByRole('group', { name: 'Date override 1', exact: true })
  await override.getByLabel('Date', { exact: true }).fill('2030-12-24')
  const unavailable = override.getByRole('checkbox', { name: 'Unavailable all day', exact: true })
  const touchLabel = override.locator('label.checkbox')
  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const target = await touchLabel.boundingBox()
    expect(target?.width, `override target width at ${width}px`).toBeGreaterThanOrEqual(44)
    expect(target?.height, `override target height at ${width}px`).toBeGreaterThanOrEqual(44)

    // Activate in the label padding outside the native checkbox.
    await touchLabel.tap({ position: { x: 40, y: 4 } })
    await expect(unavailable).not.toBeChecked()
    await touchLabel.tap({ position: { x: 40, y: 4 } })
    await expect(unavailable).toBeChecked()
  }
})

test('marks staged removals and gives interval icon buttons contextual names', async ({
  page,
  app,
}) => {
  await openAuditPage(page, app, 'availability-editor')
  await page.getByRole('button', { name: 'Add a date override', exact: true }).click()
  const override = page.getByRole('group', { name: 'Date override 1', exact: true })
  await override.getByLabel('Date', { exact: true }).fill('2030-12-24')
  await override.getByRole('button', { name: /^Remove override:/ }).click()
  await expect(override.locator('s')).toHaveCSS('text-decoration-line', 'line-through')
  await expect(override.getByText('Removal pending save', { exact: true })).toBeVisible()
  await override.getByRole('button', { name: /^Undo removal:/ }).click()
  await expect(override.getByLabel('Date', { exact: true })).toHaveValue('2030-12-24')
  await override.getByRole('checkbox', { name: 'Unavailable all day', exact: true }).uncheck()
  const removeInterval = override.getByRole('button', { name: /^Remove .+, hours 1$/ })
  await expect(removeInterval.locator('[aria-hidden="true"]')).toHaveText('×')

  const { violations, incomplete } = await new AxeBuilder({ page })
    .withRules(['label-content-name-mismatch', 'button-name'])
    .analyze()
  expect(violations.map(({ id, nodes }) => ({ id, count: nodes.length }))).toEqual([])
  for (const { id, nodes } of incomplete) {
    expect(id).toBe('label-content-name-mismatch')
    for (const { target } of nodes) {
      const [selector] = target
      if (target.length !== 1 || typeof selector !== 'string')
        throw new Error('Unexpected axe target for a schedule control')
      const button = page.locator(selector)
      await expect(button).toHaveAccessibleName(/^Remove .+, hours \d+$/)
      // The × is a decorative removal icon. The button name identifies the specific interval.
      await expect(button.locator('[aria-hidden="true"]')).toHaveText('×')
    }
  }
})
