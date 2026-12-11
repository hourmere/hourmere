import { screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { fakeApi, json, renderApp } from '../test/fake-api.tsx'
import type { ManagedSeries } from './api.ts'

const endpoint = 'GET /api/v1/booking-series/manage'
const token = 'a'.repeat(43)
const path = '/series/manage'

it('replaces the fragment and shows a fixed error for a refused capability', async () => {
  const api = fakeApi({
    [endpoint]: () => json(404, { error: 'series_not_found', message: `Untrusted ${token}` }),
  })
  const { container } = renderApp(`${path}#${token}`)

  await screen.findByRole('heading', { name: 'This link doesn’t work' })
  expect(screen.getByTestId('location').textContent).toBe(path)
  expect(api.to(endpoint)).toHaveLength(1)
  expect(api.to(endpoint)[0]).toMatchObject({
    path: '/api/v1/booking-series/manage',
    body: undefined,
  })
  expect(api.to(endpoint)[0]?.headers.get('x-series-manage-token') === token).toBe(true)
  expect(container.textContent?.includes('Untrusted')).toBe(false)
  expect(container.textContent?.includes(token)).toBe(false)
})

it('discards a malformed fragment before rendering the missing-link explanation', async () => {
  const api = fakeApi({})
  renderApp(`${path}#token=${token}`)

  await screen.findByRole('heading', { name: 'Open your series link' })
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(path))
  expect(api.to(endpoint)).toHaveLength(0)
})

it('keeps the guest list read-only even for upcoming meetings', async () => {
  const member: ManagedSeries['occurrences'][number] = {
    id: 'occurrence',
    bookingId: 'booking',
    ordinal: 1,
    title: 'Private title',
    start: '2200-01-01T10:00:00.000Z',
    end: '2200-01-01T10:30:00.000Z',
    status: 'confirmed',
    updatedSeparately: false,
    linkState: 'ready',
    location: { kind: 'google_meet', url: 'https://meet.google.com/abc-defg-hij' },
  }
  const series: ManagedSeries = {
    seriesId: 'series',
    eventTypeId: null,
    count: 2,
    createdAt: '2026-10-10T10:00:00.000Z',
    timeZone: 'UTC',
    revision: '0',
    access: 'guest',
    occurrences: [
      member,
      {
        ...member,
        id: 'teams-occurrence',
        bookingId: 'teams-booking',
        ordinal: 2,
        location: { kind: 'microsoft_teams' },
      },
    ],
  }
  const api = fakeApi({ [endpoint]: () => json(200, series) })
  renderApp(`${path}#${token}`)

  await screen.findByRole('heading', { name: 'Occurrence 1 of 2' })
  expect(screen.queryByRole('button', { name: /reschedule|cancel/i })).toBeNull()
  expect(api.to('GET /api/v1/bookings/manage')).toHaveLength(0)
  expect(screen.getByRole('link', { name: 'Join meeting' }).getAttribute('href')).toBe(
    'https://meet.google.com/abc-defg-hij',
  )
  expect(screen.getByText('Microsoft Teams')).toBeDefined()
  expect(screen.queryByRole('link', { name: 'Join Microsoft Teams' })).toBeNull()
})
