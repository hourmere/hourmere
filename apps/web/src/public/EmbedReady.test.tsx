import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appRoutes } from '../App.tsx'
import { fakeApi, json, later, renderApp } from '../test/fake-api.tsx'
import { EVENT, slotsAnswer } from '../test/public-fixtures.ts'

vi.mock('./env.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./env.ts')>()),
  detectTimeZone: () => 'America/New_York',
  preferredLocale: () => 'en-US',
  now: () => Date.parse('2026-11-01T04:30:00Z'),
}))

const QUERY = '?parentOrigin=https%3A%2F%2Fparent.example&embedId=abcdefghijklmnop1234'
const PERSONAL = '/embed/ada/intro'
const TEAM = '/embed/team/Alpha/intro'
const PERSONAL_API = '/api/v1/public/ada/intro'
const TEAM_API = '/api/v1/public/teams/Alpha/intro'

function parent(path: string) {
  const postMessage = vi.fn()
  window.history.replaceState(null, '', `${path}${QUERY}`)
  vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window)
  return postMessage
}

const ready = (postMessage: ReturnType<typeof vi.fn>) =>
  postMessage.mock.calls.filter(([data]) => data.type === 'hourmere:ready')

function expectReady(postMessage: ReturnType<typeof vi.fn>, allowEmbedParent: boolean) {
  const messages = ready(postMessage)
  expect(messages.length).toBeGreaterThan(0)
  for (const message of messages)
    expect(message).toEqual([
      { type: 'hourmere:ready', id: 'abcdefghijklmnop1234', allowEmbedParent },
      'https://parent.example',
    ])
}

beforeEach(() => window.history.replaceState(null, '', '/'))

describe('full-page links in widgets', () => {
  it.each([
    [PERSONAL, PERSONAL_API, 'en', 'Open full booking page'],
    [TEAM, TEAM_API, 'zh-CN', '打开完整预约页面'],
  ])(
    'resolves %s on main at click time without carrying hostile parent data',
    async (path, endpoint, language, label) => {
      const postMessage = parent(path)
      // Legacy widget without a parentRedirect marker, plus untrusted query fields.
      const address = `${path}${QUERY}&language=${language}&url=https://sold.example&token=private#secret`
      window.history.replaceState(null, '', address)
      fakeApi({
        'GET /api/v1/instance': () => json(200, { customDomainsEnabled: true }),
        [`GET ${endpoint}`]: () => json(200, EVENT),
        [`GET ${endpoint}/slots`]: slotsAnswer([]),
      })
      renderApp(address)
      const link = await screen.findByRole('link', { name: label })
      expect(link.getAttribute('href')).toBe(
        `/booking/open${path.slice('/embed'.length)}?language=${language}`,
      )
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
      expectReady(postMessage, false)
      for (const [data, origin] of postMessage.mock.calls) {
        expect(origin).toBe('https://parent.example')
        expect(Object.keys(data).sort()).toEqual(
          data.type === 'hourmere:ready'
            ? ['allowEmbedParent', 'id', 'type']
            : ['height', 'id', 'type'],
        )
      }
    },
  )

  it.each([false, true])(
    'keeps the existing widget when disabled or paid (paid %s)',
    async (paid) => {
      parent(PERSONAL)
      fakeApi({
        'GET /api/v1/instance': () =>
          json(200, { customDomainsEnabled: paid, termsUrl: 'https://terms.example' }),
        [`GET ${PERSONAL_API}`]: () =>
          json(200, {
            ...EVENT,
            ...(paid && {
              payment: { currency: 'usd', prices: [{ durationMinutes: 30, amountMinor: 500 }] },
            }),
          }),
        [`GET ${PERSONAL_API}/slots`]: slotsAnswer([]),
      })
      renderApp(`${PERSONAL}${QUERY}`)
      await screen.findByRole('heading', { name: 'Intro call' })
      await screen.findByRole('link', { name: 'Terms of service' })
      expect(screen.queryByRole('link', { name: 'Open full booking page' })).toBeNull()
      if (paid)
        expect(
          screen.getByRole('link', { name: 'Open booking page to pay' }).getAttribute('href'),
        ).toBe('/ada/intro')
    },
  )
})

describe('readiness for every embedded route outcome', () => {
  it('enumerates the two supported embed routes and the explicit one-time refusal', () => {
    const embedRoutes = appRoutes
      .filter(({ path }) => path?.startsWith('/embed/'))
      .map(({ path }) => path)
    expect(embedRoutes).toEqual([
      '/embed/book/:token',
      '/embed/team/:teamSlug/:slug',
      '/embed/:handle/:slug',
    ])
    expect(embedRoutes.filter((path) => path !== '/embed/book/:token')).toEqual([
      '/embed/team/:teamSlug/:slug',
      '/embed/:handle/:slug',
    ])
  })

  it('refuses one-time embeds without reading the capability or announcing readiness/completion', async () => {
    const path = '/embed/book/pAtH_0123456789abcdefghijklmnopqrstuvwxyzAB'
    const postMessage = parent(path)
    const api = fakeApi({})
    renderApp(`${path}${QUERY}`)
    await screen.findByRole('heading', { name: 'This booking link is unavailable' })
    expect(api.calls.every((call) => call.path === '/api/v1/instance')).toBe(true)
    expect(postMessage).not.toHaveBeenCalled()
  })

  // The team route shares BookingPage for individual, collective and round-robin events.
  it.each([
    [PERSONAL, PERSONAL_API, undefined, false],
    [PERSONAL, PERSONAL_API, undefined, true],
    [TEAM, TEAM_API, 'individual', false],
    [TEAM, TEAM_API, 'individual', true],
    [TEAM, TEAM_API, 'collective', false],
    [TEAM, TEAM_API, 'collective', true],
    [TEAM, TEAM_API, 'round_robin', false],
    [TEAM, TEAM_API, 'round_robin', true],
  ] as const)(
    'waits for saved settings at %s (%s, %s), then announces opt-in %s',
    async (path, endpoint, schedulingType, allowEmbedParentRedirect) => {
      const postMessage = parent(path)
      const pending = later()
      const api = fakeApi({
        [`GET ${endpoint}`]: () => pending.response,
        [`GET ${endpoint}/slots`]: slotsAnswer([]),
      })
      renderApp(`${path}${QUERY}`)
      await waitFor(() => expect(api.to(`GET ${endpoint}`)).toHaveLength(1))
      expect(screen.getByText('Loading…')).toBeDefined()
      expect(ready(postMessage)).toEqual([])
      await pending.answer(
        json(200, {
          ...EVENT,
          ...(schedulingType
            ? { handle: 'Alpha', team: { name: 'Alpha Team', slug: 'Alpha' }, schedulingType }
            : {}),
          allowEmbedParentRedirect,
        }),
      )
      await screen.findByRole('heading', { name: 'Intro call' })
      await waitFor(() => expectReady(postMessage, allowEmbedParentRedirect))
    },
  )

  it.each([
    [PERSONAL, PERSONAL_API, 404, 'event_type_not_found'],
    [TEAM, TEAM_API, 404, 'event_type_not_found'],
    [PERSONAL, PERSONAL_API, 503, 'internal_error'],
    [TEAM, TEAM_API, 503, 'internal_error'],
  ] as const)(
    'announces restrictive readiness for unavailable %s (%s, %s, %s)',
    async (path, endpoint, status, error) => {
      const postMessage = parent(path)
      fakeApi({ [`GET ${endpoint}`]: () => json(status, { error }) })
      renderApp(`${path}${QUERY}`)
      if (status === 404)
        await screen.findByRole('heading', { name: 'This booking page doesn’t exist' })
      else await screen.findByRole('button', { name: 'Try again' })
      await waitFor(() => expectReady(postMessage, false))
    },
  )

  it.each(['/embed/ada/invalid!', '/embed/team/Alpha/invalid!'])(
    'announces restrictive readiness for the non-booking page at %s',
    async (path) => {
      const postMessage = parent(path)
      const api = fakeApi({})
      renderApp(`${path}${QUERY}`)
      await screen.findByRole('heading', { name: 'This booking page doesn’t exist' })
      await waitFor(() => expectReady(postMessage, false))
      expect(api.calls.filter(({ path }) => path.startsWith('/api/v1/public/'))).toEqual([])
    },
  )

  it('announces restrictive readiness for an unmatched embed address', async () => {
    const path = '/embed/ada/intro/extra'
    const postMessage = parent(path)
    fakeApi({})
    renderApp(`${path}${QUERY}`)
    await screen.findByRole('heading', { name: 'Page not found' })
    await waitFor(() => expectReady(postMessage, false))
  })

  it.each(['/ada/invalid!', '/unknown/address/extra'])(
    'keeps ordinary not-found pages silent at %s',
    async (path) => {
      const postMessage = parent(path)
      fakeApi({})
      renderApp(`${path}${QUERY}`)
      await screen.findByRole('heading')
      expect(ready(postMessage)).toEqual([])
    },
  )
})
