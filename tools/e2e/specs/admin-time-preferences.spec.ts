import type { Page } from '@playwright/test'
import type {
  ClockPreference,
  WeekStartPreference,
} from '../../../packages/core/src/time-preferences.ts'
import { expect, fillInvitee, pickSlot, test } from '../fixtures.ts'

async function saveTimePreferences(
  page: Page,
  origin: string,
  clock: ClockPreference,
  weekStart: WeekStartPreference,
) {
  await page.goto(`${origin}/app/settings`)
  const profile = page.getByRole('region', { name: 'Profile', exact: true })
  await profile.getByRole('combobox', { name: 'Time format' }).selectOption(clock)
  await profile.getByRole('combobox', { name: 'First day of the week' }).selectOption(weekStart)
  await profile.getByRole('button', { name: 'Save profile' }).click()
  await expect(profile.getByRole('status')).toHaveText('Saved.')
}

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

test('booking times and availability follow the signed-in preferences without changing the saved times', async ({
  page,
  app,
}) => {
  await page.goto(app.url + app.personalPath)
  await pickSlot(page, page)
  await fillInvitee(page)
  const creating = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/bookings'),
  )
  await page.getByRole('button', { name: 'Confirm booking' }).click()
  const created = await creating
  expect(created.status()).toBe(201)
  const { booking } = (await created.json()) as {
    booking: { id: string; start: string; end: string }
  }
  await expect(page.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
  await app.auditSignIn(true)
  await page.goto(`${app.url}/app/availability`)
  const schedule = page.locator('.schedule-title-link')
  const path = await schedule.getAttribute('href')
  if (!path) throw new Error('The fixture schedule has no editor link')
  const scheduleId = path.split('/').at(-1)
  const saved = `${app.url}/api/v1/schedules/${scheduleId}/availability`
  const past = {
    date: '2020-03-29',
    intervals: [{ start: '13:30', end: '15:45' }],
  }
  const seeded = await page.request.put(
    `${app.url}/api/v1/schedules/${scheduleId}/overrides/${past.date}`,
    { headers: { Origin: app.url }, data: { intervals: past.intervals } },
  )
  expect(seeded.status()).toBe(201)

  await schedule.click()
  const monday = page.locator('#day-monday input[type="time"]')
  await expect(monday.first()).toHaveValue('09:00')
  await expect(monday.last()).toHaveValue('17:00')
  await page.getByRole('button', { name: 'Add a date override' }).click()
  const override = page.getByRole('group', { name: 'Date override 1', exact: true })
  const date = Temporal.Now.plainDateISO('UTC').add({ days: 14 }).toString()
  await override.getByLabel('Date', { exact: true }).fill(date)
  await override.getByRole('checkbox', { name: 'Unavailable all day' }).uncheck()
  await override.locator('input[type="time"]').first().fill('10:30')
  await override.locator('input[type="time"]').last().fill('00:00')
  const saving = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.url() === saved,
  )
  await page.getByRole('button', { name: 'Save changes' }).click()
  expect((await saving).status()).toBe(200)
  await expect(page.locator('.form-status')).toHaveText('Saved.')

  for (const { clock, weekStart, first, summary, history } of [
    { clock: 'auto', weekStart: 'auto', first: 0, summary: '09:00–17:00', history: '13:30–15:45' },
    {
      clock: '24h',
      weekStart: 'saturday',
      first: 5,
      summary: '09:00–17:00',
      history: '13:30–15:45',
    },
    {
      clock: '12h',
      weekStart: 'sunday',
      first: 6,
      summary: '9:00 AM–5:00 PM',
      history: '1:30 PM–3:45 PM',
    },
    {
      clock: '12h',
      weekStart: 'monday',
      first: 0,
      summary: '9:00 AM–5:00 PM',
      history: '1:30 PM–3:45 PM',
    },
  ] as const) {
    await test.step(`${clock} clock and ${weekStart} week`, async () => {
      if (weekStart !== 'auto') await saveTimePreferences(page, app.url, clock, weekStart)
      const time = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        hour: 'numeric',
        minute: '2-digit',
        ...(clock === 'auto' ? {} : { hourCycle: clock === '24h' ? 'h23' : 'h12' }),
      })
      const range = `${time.format(new Date(booking.start))} – ${time.format(new Date(booking.end))}`
      await page.goto(`${app.url}/app/bookings`)
      const listed = page.getByRole('listitem').filter({ hasText: 'Fixture Invitee' })
      await expect(listed.locator('time')).toHaveAttribute('datetime', booking.start)
      await expect(listed.locator('time span').last()).toHaveText(range)

      // Open the booking from the list once it shows the saved clock preference.
      await listed.getByRole('link').click()
      await expect(page).toHaveURL(`${app.url}/app/bookings/${booking.id}`)
      const when = page.getByRole('region', { name: 'When', exact: true })
      await expect(when.locator('time')).toHaveAttribute('datetime', booking.start)
      await expect(when.locator('.when')).toContainText(range)

      await page.goto(`${app.url}/app/availability`)
      await expect(page.locator('.card-main')).toContainText(`Mon–Fri ${summary}`)
      await schedule.click()
      await expect(page.locator('.weekday-toggle')).toHaveText([
        ...weekdays.slice(first),
        ...weekdays.slice(0, first),
      ])
      await expect(monday.first()).toHaveValue('09:00')
      await expect(monday.last()).toHaveValue('17:00')
      await expect(override.getByLabel('Date', { exact: true })).toHaveValue(date)
      await expect(override.locator('input[type="time"]').first()).toHaveValue('10:30')
      await expect(override.locator('input[type="time"]').last()).toHaveValue('00:00')
      await page.getByText('Past date overrides (1)', { exact: true }).click()
      await expect(page.locator('.past-overrides li')).toContainText(history)
    })
  }
  const snapshot = await page.request.get(saved)
  expect(snapshot.status()).toBe(200)
  expect((await snapshot.json()).overrides).toEqual([
    past,
    { date, intervals: [{ start: '10:30', end: '24:00' }] },
  ])
})

test('analytics keeps Berlin DST buckets and moves the chart week boundaries', async ({
  page,
  app,
}) => {
  await app.seedAnalyticsHistory()
  await app.auditSignIn(true)
  const startDate = '2026-03-27'
  const endDate = '2026-04-06'
  const timeZone = 'Europe/Berlin'

  for (const { weekStart, boundaries } of [
    { weekStart: 'auto', boundaries: ['2', '9'] },
    { weekStart: 'monday', boundaries: ['3', '10'] },
    { weekStart: 'sunday', boundaries: ['2', '9'] },
    { weekStart: 'saturday', boundaries: ['1', '8'] },
  ] as const) {
    await test.step(`${weekStart} week boundaries in the Berlin report`, async () => {
      if (weekStart !== 'auto') await saveTimePreferences(page, app.url, 'auto', weekStart)
      await page.goto(`${app.url}/app/analytics`)
      await page.getByLabel('Start date').fill(startDate)
      await page.getByLabel('End date').fill(endDate)
      const zone = page.locator('#timeZone')
      await zone.fill(timeZone)
      await zone.press('Enter')
      const loading = page.waitForResponse((response) => {
        const url = new URL(response.url())
        return (
          url.pathname === '/api/v1/analytics/bookings' &&
          url.searchParams.get('startDate') === startDate &&
          url.searchParams.get('endDate') === endDate &&
          url.searchParams.get('timeZone') === timeZone
        )
      })
      await page.getByRole('button', { name: 'Update report' }).click()
      const loaded = await loading
      expect(loaded.status()).toBe(200)
      const report = await loaded.json()
      expect(report).toMatchObject({
        startDate,
        endDate,
        timeZone,
        totals: { created: 4, rescheduled: 0, cancelled: 0, noShows: 0 },
      })
      expect(report.data.slice(1, 4)).toMatchObject([
        { date: '2026-03-28', created: 1 },
        { date: '2026-03-29', created: 2 },
        { date: '2026-03-30', created: 1 },
      ])
      const table = page.getByRole('table', { name: 'Daily booking activity' })
      await expect(table.getByRole('rowheader')).toHaveCount(11)
      const transition = table.getByRole('row').filter({
        has: page.locator('time[datetime="2026-03-29"]'),
      })
      await expect(transition.getByRole('cell').first()).toHaveText('2')
      const plots = page.getByRole('application')
      await expect(plots).toHaveCount(3)
      for (const plot of await plots.all()) {
        const lines = plot.locator('.analytics-chart-week-start')
        await expect(lines).toHaveCount(boundaries.length)
        for (const [index, line] of (await lines.all()).entries()) {
          await expect(line).toHaveAttribute('x1', boundaries[index] ?? '')
        }
      }
    })
  }
})
