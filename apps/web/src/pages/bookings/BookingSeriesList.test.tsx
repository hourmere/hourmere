import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import type { Schemas } from '../../api/client.ts'
import { chooseLanguage } from '../../i18n/store.ts'
import { bookingName } from '../../test/booking-rows.ts'
import { fakeApi, json, profile, renderApp, signedIn } from '../../test/fake-api.tsx'
import { booking } from '../../test/fixtures.ts'

const series: Schemas['BookingSeriesSummary'] = {
  seriesId: '00000000-0000-7000-8000-000000000099',
  eventTypeId: null,
  revision: '1',
  timeZone: 'UTC',
  count: 3,
  createdAt: '2030-01-01T09:00:00Z',
}

it('links the hosted series and labels only series members using their immutable position', async () => {
  const user = userEvent.setup()
  const { to } = fakeApi({
    ...signedIn,
    ...profile(),
    'GET /api/v1/bookings': () =>
      json(200, {
        data: [
          booking(),
          booking({
            id: 'member',
            title: 'Moved occurrence',
            series: { id: series.seriesId, ordinal: 2, count: 3 },
          }),
        ],
        nextCursor: null,
      }),
    'GET /api/v1/booking-series': () => json(200, { data: [series], nextAfter: null }),
  })
  renderApp('/app/bookings')

  const entry = await screen.findByRole('link', { name: 'Booking series' })
  const row = (await screen.findByRole('link', { name: bookingName('Moved occurrence') })).closest(
    'li',
  ) as HTMLElement
  const occurrence = within(row).getByRole('link', { name: /^Occurrence 2 of 3 / })
  expect(occurrence.getAttribute('href')).toBe(`/app/booking-series/${series.seriesId}`)
  expect(screen.getAllByRole('link', { name: /Occurrence \d of \d/ })).toHaveLength(1)
  expect(to('GET /api/v1/booking-series')).toMatchObject([
    { path: '/api/v1/booking-series?limit=1' },
  ])

  await user.click(entry)
  const listEntry = await screen.findByRole('link', { name: /^Series created / })
  expect(listEntry.getAttribute('href')).toBe(`/app/booking-series/${series.seriesId}`)
})

it('keeps the discovery link hidden for empty and unavailable reads', async () => {
  let unavailable = false
  fakeApi({
    ...signedIn,
    ...profile(),
    'GET /api/v1/bookings': () => json(200, { data: [], nextCursor: null }),
    'GET /api/v1/booking-series': () =>
      unavailable ? json(403, { error: 'forbidden' }) : json(200, { data: [], nextAfter: null }),
  })
  const home = renderApp('/app/bookings')
  await screen.findByText('No upcoming bookings.')
  expect(screen.queryByRole('link', { name: 'Booking series' })).toBeNull()
  home.unmount()

  unavailable = true
  renderApp('/app/booking-series')
  expect((await screen.findByRole('alert')).textContent).toContain('Could not load booking series.')
  expect(screen.queryByText('No booking series in this space.')).toBeNull()
})

it('paginates with nextAfter and uses the Chinese admin catalogue', async () => {
  chooseLanguage('zh-CN')
  const user = userEvent.setup()
  fakeApi({
    ...signedIn,
    ...profile(),
    'GET /api/v1/booking-series': ({ path }) =>
      path.endsWith(`?after=${series.seriesId}`)
        ? json(200, {
            data: [{ ...series, seriesId: 'previous-series', count: 2 }],
            nextAfter: null,
          })
        : json(200, { data: [series], nextAfter: series.seriesId }),
  })
  renderApp('/app/booking-series')

  const heading = await screen.findByRole('heading', { name: '系列预约' })
  await screen.findByText('共 3 场（UTC）')
  const next = within(screen.getByRole('navigation', { name: '系列预约分页' })).getByRole(
    'button',
    { name: '下一页' },
  )
  await user.click(next)
  expect(document.activeElement).toBe(heading)
  await screen.findByText('共 2 场（UTC）')
  expect(screen.queryByText('共 3 场（UTC）')).toBeNull()
})
