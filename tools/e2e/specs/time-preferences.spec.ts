import type { Page } from '@playwright/test'
import { expect, fillInvitee, pickSlot, test } from '../fixtures.ts'

const display = (page: Page) => page.locator('.visitor-time-display')
const englishClock = /\b(?:AM|PM)\b/

async function showAvailableTimes(page: Page, firstWeekday: string) {
  const calendar = page.locator('.calendar-grid')
  await expect(calendar.getByRole('columnheader').first()).toHaveAttribute('abbr', firstWeekday)
  await expect(calendar).toHaveAttribute('aria-busy', 'false')
  const day = calendar.locator('button.day-available').first()
  await day.click()
  return page.locator('.slots button').first()
}

test('public time display follows the visitor even when the host is signed in', async ({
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
  const manageLink = await page
    .getByLabel('Your link to change or cancel this booking')
    .inputValue()

  await app.auditSignIn(true)
  const bookingUrl = `${app.url}/app/bookings/${booking.id}`
  await page.goto(bookingUrl)
  await page.getByRole('button', { name: 'Reschedule', exact: true }).click()
  const automaticTime = await showAvailableTimes(page, 'Sunday')
  await expect(automaticTime).toHaveText(englishClock)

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
  await expect(visitorTime).toHaveText(englishClock)
  const controls = display(page)
  const trigger = controls.locator('summary')
  const visitorClock = controls.getByRole('combobox', { name: 'Time format' })
  const visitorWeek = controls.getByRole('combobox', { name: 'First day of the week' })
  await trigger.click()
  await expect(visitorClock).toHaveValue('auto')
  await expect(visitorWeek).toHaveValue('auto')
  await visitorClock.selectOption('24h')
  await expect(visitorTime).toHaveText(/^\d{2}:\d{2}$/)
  await visitorClock.selectOption('12h')
  await expect(visitorTime).toHaveText(englishClock)
  const calendar = page.getByRole('grid')
  const middle = calendar.locator('button[data-day$="-15"]')
  const middleDay = await middle.getAttribute('data-day')
  if (!middleDay) throw new Error('Expected the middle day of the booking calendar')
  const middleDate = Temporal.PlainDate.from(middleDay)
  for (const [choice, first, weekday] of [
    ['sunday', 'Sunday', 7],
    ['saturday', 'Saturday', 6],
    ['monday', 'Monday', 1],
  ] as const) {
    await visitorWeek.selectOption(choice)
    await expect(calendar.getByRole('columnheader').first()).toHaveAttribute('abbr', first)
    await trigger.click()
    const firstDate = middleDate.subtract({ days: (middleDate.dayOfWeek - weekday + 7) % 7 })
    await middle.press('Home')
    await expect(calendar.locator(`[data-day="${firstDate}"]`)).toBeFocused()
    await page.keyboard.press('End')
    await expect(calendar.locator(`[data-day="${firstDate.add({ days: 6 })}"]`)).toBeFocused()
    await trigger.click()
  }
  await visitorClock.selectOption('24h')

  // The visitor's saved settings apply on a new navigation and to the private booking flow.
  await page.reload()
  await expect(await showAvailableTimes(page, 'Monday')).toHaveText(/^\d{2}:\d{2}$/)
  await page.goto(`${app.url}/booking`)
  await expect(page.getByRole('heading', { name: 'Open your booking link' })).toBeVisible()
  await page.evaluate((fragment) => {
    window.location.hash = fragment
  }, new URL(manageLink).hash)
  await expect(page.getByRole('heading', { name: 'Your booking', exact: true })).toBeVisible()
  const summaryTime = page.locator('.booking-details dd').filter({ has: page.locator('time') })
  await expect(summaryTime).toContainText(/\d{2}:\d{2}/)
  await expect(summaryTime).not.toContainText(englishClock)
  await page.getByRole('button', { name: 'Reschedule', exact: true }).click()
  const movingTime = await showAvailableTimes(page, 'Monday')
  await expect(movingTime).toHaveText(/^\d{2}:\d{2}$/)
  await trigger.click()
  await visitorClock.selectOption('12h')
  await visitorWeek.selectOption('sunday')
  await expect(calendar.getByRole('columnheader').first()).toHaveAttribute('abbr', 'Sunday')
  await expect(movingTime).toHaveText(englishClock)
  expect(privateReads).toEqual([])
})

test('public slots keep both New York clock changes correct in English, Chinese and German', async ({
  page,
  app,
}) => {
  const zone = 'America/New_York'
  // Stay independent of the runner's calendar. Real UTC working hours offer starts
  // on both sides of each upcoming transition in the visitor's zone.
  const first = Temporal.Now.zonedDateTimeISO(zone).add({ days: 2 }).getTimeZoneTransition('next')
  const second = first?.getTimeZoneTransition('next')
  if (!first || !second) throw new Error('Expected two New York daylight-saving transitions')
  const transitions = [first, second].map((transition) => {
    const spring =
      transition.offsetNanoseconds > transition.subtract({ seconds: 1 }).offsetNanoseconds
    return {
      transition,
      spring,
      date: transition.toPlainDate().toString(),
      intervals: [
        {
          start: transition
            .subtract({ minutes: spring ? 30 : 60 })
            .withTimeZone('UTC')
            .toPlainTime()
            .toString({ smallestUnit: 'minute' }),
          end: transition
            .add({ hours: 1 })
            .withTimeZone('UTC')
            .toPlainTime()
            .toString({ smallestUnit: 'minute' }),
        },
      ],
    }
  })

  await app.auditSignIn(true)
  const schedules = await page.request.get(`${app.url}/api/v1/schedules`)
  expect(schedules.status()).toBe(200)
  const { data } = (await schedules.json()) as { data: { id: string }[] }
  expect(data).toHaveLength(1)
  const scheduleUrl = `${app.url}/api/v1/schedules/${data[0]?.id}`
  const updated = await page.request.patch(scheduleUrl, {
    headers: { Origin: app.url },
    data: { timeZone: 'UTC', weeklyHours: {} },
  })
  expect(updated.status()).toBe(200)
  for (const { date, intervals } of transitions) {
    const saved = await page.request.put(`${scheduleUrl}/overrides/${date}`, {
      headers: { Origin: app.url },
      data: { intervals },
    })
    expect(saved.status()).toBe(201)
  }
  await app.auditSignIn(false)
  await page.addInitScript((timeZone) => {
    localStorage.setItem('hourmere-visitor-time-zone', timeZone)
  }, zone)

  const cases = [
    {
      language: 'en',
      choice: 'English',
      firstDay: 'Sunday',
      spring: ['1:30 AM', '3:00 AM', '3:30 AM'],
      fall: ['1:00 AM EDT', '1:30 AM EDT', '1:00 AM EST', '1:30 AM EST'],
    },
    {
      language: 'zh-CN',
      choice: '简体中文',
      firstDay: '星期一',
      spring: ['01:30', '03:00', '03:30'],
      fall: ['GMT-4 01:00', 'GMT-4 01:30', 'GMT-5 01:00', 'GMT-5 01:30'],
    },
    {
      language: 'de',
      choice: 'Deutsch',
      firstDay: 'Montag',
      spring: ['1:30', '3:00', '3:30'],
      fall: ['01:00 GMT-4', '01:30 GMT-4', '01:00 GMT-5', '01:30 GMT-5'],
    },
  ]
  for (const { transition, spring, date } of transitions) {
    // Only position the browser's month. The server clock and slot API run normally.
    const monthStart = transition.with({ day: 1, hour: 0, minute: 0, second: 0 })
    await page.clock.setFixedTime(monthStart.epochMilliseconds)
    await page.goto(app.url + app.personalPath)
    const calendar = page.getByRole('grid')
    await expect(calendar).toHaveAttribute('aria-busy', 'false')
    await calendar.locator(`button[data-day="${date}"]`).click()
    const slots = page.locator('.slots button')
    for (const fixture of cases) {
      await page.locator('.public-language-trigger').click()
      await page.getByRole('menuitemradio', { name: fixture.choice, exact: true }).click()
      await expect(page.locator('html')).toHaveAttribute('lang', fixture.language)
      await expect(calendar.getByRole('columnheader').first()).toHaveAttribute(
        'abbr',
        fixture.firstDay,
      )
      await expect(slots).toHaveText(spring ? fixture.spring : fixture.fall)
    }
  }
})
