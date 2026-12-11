import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import type { Schemas } from '../../api/client.ts'
import { fakeApi, json, ME, renderApp, signedIn } from '../../test/fake-api.tsx'

const seriesId = '00000000-0000-7000-8000-000000000099'
const read = `GET /api/v1/booking-series/${seriesId}`
const cancel = `POST /api/v1/booking-series/${seriesId}/cancel`
const path = `/app/booking-series/${seriesId}`

const first: Schemas['BookingSeriesOccurrence'] = {
  id: 'first',
  bookingId: 'first-booking',
  ordinal: 1,
  status: 'confirmed',
  start: '2099-06-01T09:00:00Z',
  end: '2099-06-01T09:30:00Z',
  title: 'Test member',
  updatedSeparately: false,
  linkState: 'none',
  location: null,
}
const second: Schemas['BookingSeriesOccurrence'] = {
  ...first,
  id: 'second',
  bookingId: 'second-booking',
  ordinal: 2,
  start: '2099-06-08T09:00:00Z',
  end: '2099-06-08T09:30:00Z',
}
const series: Schemas['BookingSeriesDetail'] = {
  access: 'host',
  occurrences: [first, second],
  count: 2,
  timeZone: 'UTC',
  eventTypeId: null,
  revision: '1',
  seriesId,
  createdAt: '2099-05-01T09:00:00Z',
}

it('recovers a lost tail-cancellation receipt with its exact original key, revision and selection', async () => {
  const user = userEvent.setup()
  const cancelled = { ...second, status: 'cancelled' }
  let cancelledOnServer = false
  const { to } = fakeApi({
    ...signedIn,
    [read]: () =>
      json(
        200,
        cancelledOnServer ? { ...series, occurrences: [first, cancelled], revision: '2' } : series,
      ),
    [cancel]: () => {
      if (!cancelledOnServer) {
        cancelledOnServer = true
        throw new TypeError('Response lost')
      }
      return json(200, {
        seriesId,
        revision: '2',
        replayed: true,
        affected: [cancelled],
        unchanged: [first],
      })
    },
  })
  renderApp(path)
  const row = await screen.findByRole('article', { name: 'Occurrence 2 of 2' })
  await user.click(within(row).getByRole('button', { name: 'Cancel this and following' }))
  const dialog = screen.getByRole('dialog')
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
  await user.type(
    within(dialog).getByRole('textbox', { name: /^Reason\s*\(optional\)$/ }),
    'Schedule changed',
  )
  await user.click(within(dialog).getByRole('button', { name: 'Confirm series cancellation' }))
  expect((await within(dialog).findByRole('alert')).textContent).toContain('could not be confirmed')
  await user.click(within(dialog).getByRole('button', { name: 'Try again' }))
  const summary = await screen.findByRole('region', { name: 'Series cancellation summary' })
  expect(within(summary).getByRole('heading', { name: 'Cancelled: 1' })).toBeDefined()
  expect(within(summary).getByRole('heading', { name: 'Unchanged: 1' })).toBeDefined()
  expect(await within(row).findByText('Cancelled')).toBeDefined()

  const writes = to(cancel)
  expect(writes).toHaveLength(2)
  const key = writes[0]?.headers.get('Idempotency-Key')
  expect(key).toMatch(/^[a-f0-9]{32}$/)
  for (const write of writes) {
    expect(write.headers.get('Idempotency-Key')).toBe(key)
    expect(write.headers.get('X-Expected-Organization-Id')).toBe(ME.organization.id)
    expect(write.body).toEqual({
      scope: 'following',
      fromOrdinal: 2,
      expectedRevision: '1',
      reason: 'Schedule changed',
    })
  }
})

it('reloads moved members after a stale cancellation and requires fresh confirmation', async () => {
  const user = userEvent.setup()
  let movedOnServer = false
  const moved = { ...second, bookingId: 'second-successor', updatedSeparately: true }
  const { to } = fakeApi({
    ...signedIn,
    [read]: () =>
      json(200, movedOnServer ? { ...series, occurrences: [first, moved], revision: '2' } : series),
    [cancel]: () => {
      movedOnServer = true
      return json(409, { error: 'series_changed' })
    },
  })
  renderApp(path)
  await user.click(await screen.findByRole('button', { name: 'Cancel all upcoming' }))
  const dialog = screen.getByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: 'Confirm series cancellation' }))
  expect((await within(dialog).findByRole('alert')).textContent).toContain('This series changed.')
  expect(within(dialog).queryByRole('button', { name: 'Confirm series cancellation' })).toBeNull()
  await user.click(within(dialog).getByRole('button', { name: 'Close' }))
  const row = await screen.findByRole('article', { name: 'Occurrence 2 of 2' })
  expect(await within(row).findByText('Updated separately')).toBeDefined()
  expect(within(row).getByRole('link', { name: 'View booking' }).getAttribute('href')).toBe(
    '/app/bookings/second-successor',
  )
  await waitFor(() => expect(to(read)).toHaveLength(2))
  expect(to(cancel)).toMatchObject([{ body: { scope: 'all', expectedRevision: '1' } }])
})
