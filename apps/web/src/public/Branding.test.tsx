import { brandPalette } from '@hourmere/core/brand-contrast'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter } from 'react-router'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App.tsx'
import { fakeApi, json, later, renderApp } from '../test/fake-api.tsx'
import { booking, EVENT, managed, slotsAnswer, TOKEN } from '../test/public-fixtures.ts'
import { BookingFrameContext } from './embed-context.ts'
import { BrandLogo } from './PublicLayout.tsx'

vi.mock('./env.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./env.ts')>()),
  detectTimeZone: () => 'America/New_York',
  preferredLocale: () => 'en-US',
  now: () => Date.parse('2026-11-01T04:30:00Z'),
}))

const BRAND = {
  name: 'Example organization',
  primaryColor: '#5c248a',
  logoDataUrl: null,
  logoUrl: `/api/v1/public/branding/example/logo/${'a'.repeat(64)}`,
}
const START = '2026-11-02T14:00:00Z'
const ONE_TIME = 'pAtH_0123456789abcdefghijklmnopqrstuvwxyzAB'
const mark = { name: 'Powered by Hourmere' }

beforeAll(async () => {
  await Promise.all([
    import('./BookingPage.tsx'),
    import('./HostPage.tsx'),
    import('./ManageBookingPage.tsx'),
    import('./Embed.tsx'),
  ])
})
beforeEach(() => window.history.replaceState(null, '', '/'))

function expectBrand(hideAttribution = false) {
  const logo = screen.getByRole('img', { name: BRAND.name })
  expect(logo.getAttribute('src')).toBe(BRAND.logoUrl)
  expect(logo.getAttribute('width')).toBe('192')
  expect(logo.getAttribute('height')).toBe('64')
  const frame = screen.getByRole('main').parentElement as HTMLElement
  const palette = brandPalette(BRAND.primaryColor)
  expect(frame.classList.contains('public-branded')).toBe(true)
  expect(frame.style.getPropertyValue('--brand-light-accent')).toBe(palette?.light.accent)
  expect(frame.style.getPropertyValue('--brand-dark-focus')).toBe(palette?.dark.focus)
  if (hideAttribution) expect(screen.queryByRole('link', mark)).toBeNull()
  else expect(screen.getByRole('link', mark)).toBeDefined()
  return logo
}

describe('organization branding on public pages', () => {
  it('uses only a fetched PNG in the frame and removes a broken image without exposing details', async () => {
    fakeApi({
      [`GET ${BRAND.logoUrl}`]: () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { 'content-type': 'image/png' },
        }),
    })
    const { container } = render(
      <BookingFrameContext value={true}>
        <BrandLogo branding={BRAND} />
      </BookingFrameContext>,
    )
    const logo = await screen.findByRole('img', { name: BRAND.name })
    expect(logo.getAttribute('src')).toBe('data:image/png;base64,AQID')
    fireEvent.error(logo)
    expect(container.innerHTML).toBe('')
  })

  it.each([404, 200])('ignores a non-image logo response in the frame (%i)', async (status) => {
    const pending = later()
    const api = fakeApi({ [`GET ${BRAND.logoUrl}`]: () => pending.response })
    const { container } = render(
      <BookingFrameContext value={true}>
        <BrandLogo branding={BRAND} />
      </BookingFrameContext>,
    )
    await waitFor(() => expect(api.to(`GET ${BRAND.logoUrl}`)).toHaveLength(1))
    await pending.answer(json(status, { message: 'PRIVATE logo error' }))
    expect(container.innerHTML).toBe('')
  })

  it.each([false, undefined, null, 'true', 1])(
    'keeps attribution visible without an explicit grant (%j)',
    async (hideAttribution) => {
      fakeApi({
        'GET /api/v1/public/ada/intro': () => json(200, { ...EVENT, hideAttribution }),
        'GET /api/v1/public/ada/intro/slots': slotsAnswer([]),
      })
      renderApp('/ada/intro?hideAttribution=true')
      await screen.findByRole('heading', { name: 'Intro call' })
      expect(screen.getByRole('link', mark)).toBeDefined()
    },
  )

  it.each([
    ['/ada/intro', '/api/v1/public/ada/intro'],
    ['/embed/team/Alpha/intro', '/api/v1/public/teams/Alpha/intro'],
    [`/book/${ONE_TIME}`, `/api/v1/book/${ONE_TIME}`],
  ])(
    'hides only the granted footer mark at %s, even without a logo or colour',
    async (path, api) => {
      const event = { ...EVENT, hideAttribution: true }
      fakeApi({
        'GET /api/v1/instance': () =>
          json(200, {
            privacyPolicyUrl: 'https://example.org/privacy',
            termsUrl: 'https://example.org/terms',
          }),
        [`GET ${api}`]: () => json(200, path.startsWith('/book/') ? { eventType: event } : event),
        [`GET ${api}/slots`]: slotsAnswer([]),
      })
      renderApp(path)
      await screen.findByRole('heading', { name: 'Intro call' })
      expect(screen.queryByRole('link', mark)).toBeNull()
      expect(
        (await screen.findByRole('link', { name: 'Privacy policy' })).getAttribute('href'),
      ).toBe('https://example.org/privacy')
      expect(screen.getByRole('link', { name: 'Terms of service' }).getAttribute('href')).toBe(
        'https://example.org/terms',
      )
    },
  )

  it('drops the previous owner’s grant while navigating and ignores a late grant after an error', async () => {
    const prior = later()
    const next = later()
    const api = fakeApi({
      'GET /api/v1/public/ada': () =>
        json(200, { host: EVENT.host, eventTypes: [EVENT], hideAttribution: true }),
      'GET /api/v1/public/ada/intro': () => prior.response,
      'GET /api/v1/public/teams/Alpha/intro': () => next.response,
    })
    render(
      <MemoryRouter initialEntries={['/ada']}>
        <Link to="/team/Alpha/intro">Switch space</Link>
        <App />
      </MemoryRouter>,
    )
    await screen.findByRole('heading', { name: 'Ada Lovelace' })
    expect(screen.queryByRole('link', mark)).toBeNull()
    await userEvent.click(screen.getByRole('link', { name: /Intro call/ }))
    await waitFor(() => expect(api.to('GET /api/v1/public/ada/intro')).toHaveLength(1))
    expect(screen.getByRole('link', mark)).toBeDefined()
    await userEvent.click(screen.getByRole('link', { name: 'Switch space' }))
    await waitFor(() => expect(api.to('GET /api/v1/public/teams/Alpha/intro')).toHaveLength(1))
    await next.answer(json(503, { error: 'internal_error', hideAttribution: true }))
    await screen.findByRole('alert')
    await prior.answer(json(200, { ...EVENT, hideAttribution: true }))
    expect(screen.getByRole('alert')).toBeDefined()
    expect(screen.getByRole('link', mark)).toBeDefined()
  })

  it.each([
    ['/ada/intro', '/api/v1/public/ada/intro'],
    ['/team/Alpha/intro', '/api/v1/public/teams/Alpha/intro'],
    ['/embed/ada/intro', '/api/v1/public/ada/intro'],
    ['/embed/team/Alpha/intro', '/api/v1/public/teams/Alpha/intro'],
    [`/book/${ONE_TIME}`, `/api/v1/book/${ONE_TIME}`],
  ])(
    'renders the scoped brand at %s, including shared inline/popup embed content',
    async (path, api) => {
      const event = { ...EVENT, branding: BRAND }
      fakeApi({
        [`GET ${api}`]: () => json(200, path.startsWith('/book/') ? { eventType: event } : event),
        [`GET ${api}/slots`]: slotsAnswer([]),
      })
      renderApp(path)
      await screen.findByRole('heading', { name: 'Intro call' })
      const logo = expectBrand()
      fireEvent.error(logo)
      expect(logo.style.visibility).toBe('hidden')
      expect(logo.getAttribute('height')).toBe('64')
    },
  )

  it('renders the personal organization brand on the host page', async () => {
    fakeApi({
      'GET /api/v1/public/ada': () =>
        json(200, { host: EVENT.host, eventTypes: [EVENT], branding: BRAND }),
    })
    renderApp('/ada')
    await screen.findByRole('heading', { name: 'Ada Lovelace' })
    expectBrand()
  })

  it.each(['', '&action=reschedule', '&action=cancel'])(
    'keeps the booking organization brand on manage pages %s',
    async (action) => {
      fakeApi({
        'GET /api/v1/bookings/manage': () =>
          json(200, { ...managed(), branding: BRAND, hideAttribution: true }),
        'GET /api/v1/bookings/manage/slots': slotsAnswer([]),
      })
      renderApp(`/booking#token=${TOKEN}${action}`)
      await screen.findByRole('img', { name: BRAND.name })
      expectBrand()
    },
  )

  it('retains branding on read-only imported booking management', async () => {
    fakeApi({
      'GET /api/v1/bookings/manage': () =>
        json(200, { ...managed(), source: 'import', branding: BRAND }),
    })
    renderApp(`/booking#token=${TOKEN}`)
    await screen.findByText(
      'This imported booking is read-only and managed in the original system.',
    )
    expectBrand()
  })

  it.each([false, true])(
    'retains the brand through booking confirmation with hideAttribution=%s',
    async (hideAttribution) => {
      const user = userEvent.setup()
      fakeApi({
        'GET /api/v1/public/ada/intro': () =>
          json(200, { ...EVENT, branding: BRAND, hideAttribution }),
        'GET /api/v1/public/ada/intro/slots': slotsAnswer([START]),
        'POST /api/v1/public/ada/intro/bookings': () =>
          json(201, { booking: booking(), manageToken: TOKEN }),
      })
      renderApp('/ada/intro')
      await user.click(await screen.findByRole('button', { name: 'Monday, November 2, available' }))
      await user.click(screen.getByRole('button', { name: '9:00 AM' }))
      await user.type(screen.getByLabelText('Your name'), 'Grace Hopper')
      await user.type(screen.getByLabelText('Email'), 'grace@example.com')
      await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
      await screen.findByRole('heading', { name: 'You’re booked' })
      expectBrand(hideAttribution)
      expect(screen.getByRole('link', { name: 'Create your own booking link' })).toBeDefined()
    },
  )

  it.each([
    undefined,
    { ...BRAND, primaryColor: 'not-a-color', logoUrl: 'https://external.example/logo.png' },
  ])('uses the default theme for absent or invalid stored branding', async (branding) => {
    fakeApi({
      'GET /api/v1/public/ada/intro': () => json(200, { ...EVENT, branding }),
      'GET /api/v1/public/ada/intro/slots': slotsAnswer([]),
    })
    renderApp('/ada/intro')
    await screen.findByRole('heading', { name: 'Intro call' })
    expect(screen.queryByRole('img', { name: BRAND.name })).toBeNull()
    const frame = screen.getByRole('main').parentElement as HTMLElement
    expect(frame.classList.contains('public-branded')).toBe(false)
    expect(frame.style.getPropertyValue('--brand-light-accent')).toBe('')
    expect(screen.getByRole('link', { name: 'Powered by Hourmere' })).toBeDefined()
  })
})
