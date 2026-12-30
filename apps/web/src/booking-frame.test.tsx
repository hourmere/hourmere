import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from './api/client.ts'
import { mountBookingFrame } from './booking-frame.tsx'
import { fakeApi, json, later } from './test/fake-api.tsx'
import { booking, EVENT, slot, slotsAnswer, TOKEN } from './test/public-fixtures.ts'

vi.mock('./public/env.ts', async (original) => ({
  ...(await original<typeof import('./public/env.ts')>()),
  now: () => Date.parse('2026-11-01T04:30:00Z'),
}))

const start = '2026-11-02T14:00:00.000Z'
const path = '/api/v1/public/teams/Acme/intro'
const initial = '/booking/frame/team/Acme/intro?context=fixture'
const address = `/team/Acme/intro?language=en&start=${start}&durationMinutes=30`
const logoUrl = `/api/v1/public/branding/owner/logo/${'a'.repeat(64)}`
const event = {
  ...EVENT,
  handle: 'Acme',
  team: { name: 'Acme', slug: 'Acme' },
  branding: { name: 'Acme', logoUrl, primaryColor: '#993355' },
}
const routes = {
  [`GET ${path}`]: () => json(200, event),
  [`GET ${path}/slots`]: slotsAnswer([start]),
  [`GET ${logoUrl}`]: () => new Response(null, { status: 404 }),
}
const invalid = () =>
  new Response(null, { status: 503, headers: { 'X-Hourmere-Frame-Invalid': '1' } })
let dispose: (() => void) | undefined

afterEach(() => {
  act(() => dispose?.())
  dispose = undefined
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
})

function openFrame(url = initial, booking = address) {
  const postMessage = vi.fn()
  const reload = vi.fn()
  vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window)
  const root = document.createElement('div')
  root.dataset.booking = encodeURIComponent(booking)
  root.dataset.context = 'fixture'
  document.body.append(root)
  history.replaceState(null, '', url)
  act(() => {
    dispose = mountBookingFrame(root, reload)
  })
  return { root, postMessage, reload }
}

async function submit() {
  const user = userEvent.setup()
  await screen.findByRole('heading', { name: 'Your details' })
  await user.type(screen.getByLabelText('Your name'), 'Grace Hopper')
  await user.type(screen.getByLabelText('Email'), 'grace@example.invalid')
  await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
}

it('rechecks the branded suggestion anonymously and opens private actions only on main', async () => {
  const logo = later()
  const network = fakeApi({
    ...routes,
    [`GET ${logoUrl}`]: () => logo.response,
    [`POST ${path}/bookings`]: () =>
      json(201, {
        booking: booking(slot(start)),
        manageToken: TOKEN,
        successRedirect: { url: 'https://studio.test/done', allowEmbedParent: true },
      }),
  })
  const storage = vi.spyOn(Storage.prototype, 'getItem')
  const cookie = vi.spyOn(document, 'cookie', 'get')
  const { postMessage } = openFrame()
  await submit()
  await screen.findByRole('heading', { name: 'You’re booked' })
  expect(network.to(`GET ${logoUrl}`)).toHaveLength(1)
  // An aborted image request answering late must not destroy the one-time capability.
  await logo.answer(invalid())
  const slots = network.to(`GET ${path}/slots`)
  expect(slots).toHaveLength(1)
  const query = new URL(slots[0]?.path ?? '', location.origin).searchParams
  expect(query.get('start')).toBe(start)
  expect(query.get('end')).toBe(slot(start).end)
  expect(query.get('durationMinutes')).toBe('30')
  const manage = `${location.origin}/booking#token=${TOKEN}`
  for (const [name, href] of [
    ['Manage booking', manage],
    ['Cancel booking', `${manage}&action=cancel`],
    ['Continue to studio.test', 'https://studio.test/done'],
  ] as const) {
    const link = screen.getByRole<HTMLAnchorElement>('link', { name })
    expect(link.href === href).toBe(true)
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
  }
  expect(network.to(`POST ${path}/bookings`)).toHaveLength(1)
  for (const [request] of vi.mocked(fetch).mock.calls) {
    expect(request).toMatchObject({
      credentials: 'omit',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      referrer: '',
    })
    const { headers, url } = request as Request
    expect(headers.has('authorization')).toBe(false)
    expect(headers.get('x-hourmere-booking-context')).toBe(
      new URL(url).pathname === '/api/v1/instance' ? null : 'fixture',
    )
  }
  expect(cookie).not.toHaveBeenCalled()
  expect(storage).not.toHaveBeenCalled()
  expect(location.pathname + location.search).toBe(initial)
  expect(postMessage).not.toHaveBeenCalled()
  await expect(api.GET('/api/v1/me')).rejects.toThrow('Booking frame unavailable')
})

it('keeps a slow logo response from discarding a booking already being committed', async () => {
  const logo = later()
  const write = later()
  const network = fakeApi({
    ...routes,
    [`GET ${logoUrl}`]: () => logo.response,
    [`POST ${path}/bookings`]: () => write.response,
  })
  openFrame()
  await submit()
  expect(network.to(`POST ${path}/bookings`)).toHaveLength(1)
  await logo.answer(invalid())
  await write.answer(json(201, { booking: booking(slot(start)), manageToken: TOKEN }))
  expect(screen.getByRole('link', { name: 'Manage booking' })).toBeDefined()
})

it.each(['logo', 'submit'])(
  'stops on invalid context at %s without replaying or leaking input',
  async (step) => {
    const network = fakeApi({
      ...routes,
      [step === 'logo' ? `GET ${logoUrl}` : `POST ${path}/bookings`]: invalid,
    })
    const { postMessage } = openFrame()
    if (step === 'submit') await submit()
    expect((await screen.findByRole('alert')).textContent).toBe('This booking link is unavailable')
    const link = screen.getByRole<HTMLAnchorElement>('link', { name: 'Open on Hourmere' })
    expect(link.href).toBe(location.origin + address)
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
    await userEvent.tab()
    expect(document.activeElement).toBe(link)
    expect(document.querySelector('input')).toBeNull()
    expect(document.body.textContent).not.toContain('Grace')
    expect(network.to(`POST ${path}/bookings`)).toHaveLength(step === 'submit' ? 1 : 0)
    await expect(api.GET('/api/v1/instance')).rejects.toThrow('Booking frame unavailable')
    expect(postMessage).not.toHaveBeenCalled()
  },
)

it('uses the admitted language on a stale frame without requesting private resources', async () => {
  fakeApi({ [`GET ${path}`]: invalid })
  openFrame(initial, '/team/Acme/intro?language=zh-CN')
  expect((await screen.findByRole('alert')).textContent).toBe('此预约链接不可用')
  expect(screen.getByRole('link', { name: '在 Hourmere 打开' })).toBeDefined()
  expect(document.documentElement.lang).toBe('zh-CN')
})

it('keeps an unavailable branded suggestion out of the details step', async () => {
  const network = fakeApi({ ...routes, [`GET ${path}/slots`]: slotsAnswer([]) })
  openFrame()
  await screen.findByText('That time is no longer available. Please pick another one.')
  expect(screen.queryByLabelText('Email')).toBeNull()
  expect(network.calls.some((call) => call.method === 'POST')).toBe(false)
})

it.each([
  initial.replace('fixture', 'replaced'),
  initial.replace('Acme', 'acme'),
  `${initial}&context=other`,
  `${initial}&language=fr`,
])('refuses a changed initial frame address before any fetch (%s)', (url) => {
  fakeApi(routes)
  const { root, reload } = openFrame(url)
  expect(reload).toHaveBeenCalledOnce()
  expect(root.childElementCount).toBe(0)
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['pushState', 'replaceState', 'popstate', 'pageshow'] as const)(
  'requires new document admission on %s and blocks subsequent requests',
  async (method) => {
    fakeApi(routes)
    const replace = history.replaceState.bind(history)
    const { root, reload } = openFrame()
    await screen.findByRole('heading', { name: 'Your details' })
    history.replaceState(null, '', '#note')
    expect(reload).not.toHaveBeenCalled()
    act(() => {
      if (method === 'popstate') {
        replace(null, '', '/booking/frame/ada/intro?context=fixture')
        window.dispatchEvent(new PopStateEvent('popstate'))
      } else if (method === 'pageshow') {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      } else {
        history[method](null, '', `${initial}&language=de`)
      }
    })
    await waitFor(() => expect(root.childElementCount).toBe(0))
    expect(reload).toHaveBeenCalledOnce()
    await expect(api.GET('/api/v1/instance')).rejects.toThrow('Booking frame unavailable')
  },
)
