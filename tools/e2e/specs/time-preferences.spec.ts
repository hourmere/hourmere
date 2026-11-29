import type { Page } from '@playwright/test'
import { expect, fillInvitee, pickSlot, test } from '../fixtures.ts'

async function showAvailableTimes(page: Page, firstWeekday: string) {
  const calendar = page.locator('.calendar-grid')
  await expect(calendar.getByRole('columnheader').first()).toHaveAttribute('abbr', firstWeekday)
  await expect(calendar).toHaveAttribute('aria-busy', 'false')
  const day = calendar.locator('button.day-available').first()
  await day.click()
  return page.locator('.slots button').first()
}

test('profile time preferences change host rescheduling while the public booking uses the visitor locale', async ({
  page,
  app,
}) => {
  const publicUrl = app.url + app.personalPath
  await page.goto(publicUrl)
  await pickSlot(page, page)
  await fillInvitee(page)
  const creating = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/bookings'),
  )
  await page.getByRole('button', { name: 'Confirm booking' }).click()
  const created = await creating
  expect(created.status()).toBe(201)
  const { booking } = (await created.json()) as { booking: { id: string } }
  await expect(page.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()

  await app.auditSignIn(true)
  const bookingUrl = `${app.url}/app/bookings/${booking.id}`
  await page.goto(bookingUrl)
  await page.getByRole('button', { name: 'Reschedule', exact: true }).click()
  const automaticTime = await showAvailableTimes(page, 'Sunday')
  await expect(automaticTime).toHaveText(/\b(?:AM|PM)\b/)

  const settingsUrl = `${app.url}/app/settings`
  await page.goto(settingsUrl)
  const profile = page.getByRole('region', { name: 'Profile', exact: true })
  const clock = profile.getByRole('combobox', { name: 'Time format', exact: true })
  const weekStart = profile.getByRole('combobox', { name: 'First day of the week', exact: true })
  await expect(clock).toHaveValue('auto')
  await expect(weekStart).toHaveValue('auto')
  await clock.selectOption('24h')
  await weekStart.selectOption('saturday')
  const saving = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      new URL(response.url()).pathname === '/api/v1/profile',
  )
  await profile.getByRole('button', { name: 'Save profile', exact: true }).click()
  expect((await saving).status()).toBe(200)
  await expect(profile.getByRole('status')).toContainText(/saved/i)

  await page.goto(bookingUrl)
  await page.getByRole('button', { name: 'Reschedule', exact: true }).click()
  const configuredTime = await showAvailableTimes(page, 'Saturday')
  await expect(configuredTime).toHaveText(/^\d{2}:\d{2}$/)

  // The host is still signed in on the same origin as the public booking page.
  const privateReads: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path === '/api/v1/profile' || path === '/api/v1/me') privateReads.push(path)
  })
  await page.goto(publicUrl)
  const visitorTime = await showAvailableTimes(page, 'Sunday')
  await expect(visitorTime).toHaveText(/\b(?:AM|PM)\b/)
  expect(privateReads).toEqual([])
})
