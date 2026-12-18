import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { fakeApi, json } from './test/fake-api.tsx'
import { booking, EVENT, slot, slotsAnswer, TOKEN } from './test/public-fixtures.ts'

vi.mock('./public/env.ts', async (original) => ({
  ...(await original<typeof import('./public/env.ts')>()),
  now: () => Date.parse('2026-11-01T04:30:00Z'),
}))

it('boots only the admitted form, rechecks the slot anonymously and keeps private actions on main', async () => {
  const start = '2026-11-02T14:00:00.000Z'
  const path = '/api/v1/public/teams/Acme/intro'
  const postMessage = vi.fn()
  vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window)
  const api = fakeApi({
    [`GET ${path}`]: () =>
      json(200, { ...EVENT, handle: 'Acme', team: { name: 'Acme', slug: 'Acme' } }),
    [`GET ${path}/slots`]: slotsAnswer([start]),
    [`POST ${path}/bookings`]: () =>
      json(201, {
        booking: booking(slot(start)),
        manageToken: TOKEN,
        successRedirect: { url: 'https://studio.test/done', allowEmbedParent: true },
      }),
  })
  const user = userEvent.setup()
  const root = document.createElement('div')
  root.id = 'root'
  root.dataset.booking = encodeURIComponent(
    `/team/Acme/intro?language=en&start=${start}&durationMinutes=30`,
  )
  document.body.append(root)
  const initial = '/booking/frame/team/Acme/intro?context=fixture'
  history.replaceState(null, '', initial)
  await act(async () => {
    await import('./booking-frame.tsx')
  })
  await screen.findByRole('heading', { name: 'Your details' })
  const slots = api.to(`GET ${path}/slots`)
  expect(slots).toHaveLength(1)
  expect(new URL(slots[0]?.path ?? '', location.origin).searchParams.get('start')).toBe(start)
  await user.type(screen.getByLabelText('Your name'), 'Grace Hopper')
  await user.type(screen.getByLabelText('Email'), 'grace@example.invalid')
  await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
  await screen.findByRole('heading', { name: 'You’re booked' })
  for (const name of ['Cancel booking', 'Continue to studio.test']) {
    const link = screen.getByRole('link', { name })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  }
  expect(api.to(`POST ${path}/bookings`)).toHaveLength(1)
  expect(
    api.calls.every(
      (call) =>
        call.path === '/api/v1/instance' ||
        call.headers.get('x-hourmere-booking-context') === 'fixture',
    ),
  ).toBe(true)
  for (const [request] of vi.mocked(fetch).mock.calls) {
    expect(request).toMatchObject({
      credentials: 'omit',
      mode: 'same-origin',
      cache: 'no-store',
      referrer: '',
    })
  }
  expect(location.pathname + location.search).toBe(initial)
  expect(postMessage).not.toHaveBeenCalled()
  await act(async () => {
    history.pushState(null, '', `${initial}&language=de`)
  })
  await waitFor(() => expect(root.childElementCount).toBe(0))
})
