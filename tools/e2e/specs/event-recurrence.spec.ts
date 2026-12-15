import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { revealEventSetting } from '../event-settings.ts'
import { expect, test } from '../fixtures.ts'

test.use({ recurringBookingsEnabled: true })

test('a team owner can enable and clear recurring bookings in the event editor', async ({
  page,
  app,
}) => {
  await app.authorizeTeamSession()
  const response = await page.request.get(`${app.url}/api/v1/event-types`)
  expect(response.status()).toBe(200)
  const { data } = (await response.json()) as { data: components['schemas']['EventType'][] }
  const event = data.find((item) => item.slug === 'round')
  if (!event) throw new Error('Missing the round-robin fixture event')

  const eventEndpoint = `${app.url}/api/v1/event-types/${event.id}`
  const instanceLoaded = page.waitForResponse(
    (result) =>
      result.request().method() === 'GET' && result.url() === `${app.url}/api/v1/instance`,
  )
  await page.goto(`${app.url}/app/event-types/${event.id}`)
  const instance = await instanceLoaded
  expect(instance.status()).toBe(200)
  expect(await instance.json()).toMatchObject({ recurringBookingsEnabled: true })

  const enabled = page.getByLabel('Allow recurring bookings', { exact: true })
  const weekly = page.getByRole('checkbox', { name: 'Weekly', exact: true })
  const monthly = page.getByRole('checkbox', { name: 'Monthly by weekday', exact: true })
  const timeZone = page.getByRole('combobox', { name: 'Time zone', exact: true })
  const maximum = page.getByLabel('Maximum occurrences', { exact: true })
  const save = page.getByRole('button', { name: 'Save changes', exact: true })
  const waitForSave = () =>
    page.waitForResponse(
      (result) => result.request().method() === 'PATCH' && result.url() === eventEndpoint,
    )

  await revealEventSetting(enabled)
  await expect(enabled).toBeVisible()
  await expect(enabled).not.toBeChecked()
  await enabled.check()
  await expect(timeZone).toHaveValue('UTC')
  await expect(maximum).toHaveValue('12')
  await weekly.check()
  await monthly.check()
  await timeZone.fill('Shanghai')
  await expect(page.getByRole('option', { name: /Asia\/Shanghai/ })).toBeVisible()
  await timeZone.press('Enter')
  await expect(timeZone).toHaveValue('Asia/Shanghai')
  await maximum.fill('4')

  const saving = waitForSave()
  await save.click()
  const saved = await saving
  expect(saved.status()).toBe(200)
  expect(await saved.json()).toMatchObject({
    recurrence: {
      timeZone: 'Asia/Shanghai',
      allowedPatterns: ['weekly', 'monthly_weekday'],
      maxOccurrences: 4,
    },
  })
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible()

  await page.reload()
  await revealEventSetting(enabled)
  await expect(enabled).toBeChecked()
  await expect(weekly).toBeChecked()
  await expect(monthly).toBeChecked()
  await expect(timeZone).toHaveValue('Asia/Shanghai')
  await expect(maximum).toHaveValue('4')
  await enabled.uncheck()

  const clearing = waitForSave()
  await save.click()
  const cleared = await clearing
  expect(cleared.status()).toBe(200)
  expect(await cleared.json()).toMatchObject({ recurrence: null })
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible()

  await page.reload()
  await revealEventSetting(enabled)
  await expect(enabled).toBeVisible()
  await expect(enabled).not.toBeChecked()
})
