import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryLanguage } from '../i18n/runtime.tsx'
import { fakeApi, json, renderApp } from '../test/fake-api.tsx'
import { EVENT, eventRoutes, TOKEN } from '../test/public-fixtures.ts'
import type {
  BookingSeriesPreview,
  CreateBookingSeries,
  PublicEventType,
  SeriesPreviewInput,
} from './api.ts'
import { BookingPage } from './BookingPage.tsx'
import { BookingFrameContext } from './embed-context.ts'

const env = vi.hoisted(() => ({ zone: 'America/New_York' }))
vi.mock('./env.ts', async (original) => ({
  ...(await original<typeof import('./env.ts')>()),
  detectTimeZone: () => env.zone,
  preferredLocale: () => 'en-US',
  now: () => Date.parse('2026-11-01T04:30:00Z'),
}))

const PAGE = '/ada/intro'
const API = `/api/v1/public${PAGE}`
const FIRST = '2026-11-01T05:30:00Z'
const SECOND_FOLD = '2026-11-01T06:30:00Z'
const SECOND = '2026-11-08T06:30:00Z'
const EVENT_WITH_SERIES = {
  ...EVENT,
  recurrence: {
    allowedPatterns: ['weekly', 'fortnightly', 'monthly_weekday'],
    maxOccurrences: 4,
    timeZone: 'America/New_York',
  },
} satisfies PublicEventType
const full: BookingSeriesPreview = {
  canBook: true,
  timeZone: 'America/New_York',
  eventRevision: 'revision-one',
  checkedAt: '2026-11-01T04:30:00Z',
  rule: { pattern: 'weekly', count: 2 },
  durationMinutes: EVENT.durationMinutes,
  occurrences: [
    {
      ordinal: 1,
      localStart: '2026-11-01T01:30:00',
      start: FIRST,
      end: '2026-11-01T06:00:00Z',
      offset: '-04:00',
      available: true,
    },
    {
      ordinal: 2,
      localStart: '2026-11-08T01:30:00',
      start: SECOND,
      end: '2026-11-08T07:00:00Z',
      offset: '-05:00',
      available: true,
    },
  ],
}

const confirm = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm series' })
const rows = () =>
  within(screen.getByRole('list', { name: 'Series dates' })).getAllByRole('listitem')

async function chooseFirst(user: ReturnType<typeof userEvent.setup>, time: string | RegExp) {
  await user.selectOptions(await screen.findByLabelText('Repeat'), 'weekly')
  await user.click(await screen.findByRole('button', { name: /November 1, available/ }))
  await user.click(screen.getByRole('button', { name: time }))
}

beforeEach(() => {
  env.zone = 'America/New_York'
  window.history.replaceState(null, '', '/')
})

describe('public series booking', () => {
  it('books a suggested series in the dedicated frame even when the browser blocks its logo', async () => {
    const user = userEvent.setup()
    const postMessage = vi.fn()
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window)
    const logoUrl = `/api/v1/public/branding/example/logo/${'a'.repeat(64)}`
    const api = fakeApi({
      ...eventRoutes(
        {
          ...EVENT_WITH_SERIES,
          host: { ...EVENT.host, image: '/avatars/ada.png' },
          branding: { name: 'Studio', primaryColor: '#5c248a', logoDataUrl: null, logoUrl },
        },
        [FIRST],
      ),
      [`GET ${logoUrl}`]: () => {
        throw new TypeError('PRIVATE logo error')
      },
      [`POST ${API}/series-preview`]: () => json(200, full),
      [`POST ${API}/booking-series`]: () =>
        json(201, {
          manageToken: TOKEN,
          occurrences: full.occurrences,
          replayed: false,
        }),
    })
    render(
      <MemoryRouter initialEntries={[`${PAGE}?start=${FIRST}&durationMinutes=30`]}>
        <MemoryLanguage language="en">
          <BookingFrameContext value={true}>
            <Routes>
              <Route path="/:handle/:slug" element={<BookingPage />} />
            </Routes>
          </BookingFrameContext>
        </MemoryLanguage>
      </MemoryRouter>,
    )
    await screen.findByRole('heading', { name: 'Your details' })
    expect(document.querySelector('.host-avatar')?.textContent).toBe('AL')
    expect(document.querySelector('.public-brand-logo')).toBeNull()
    expect(document.body.textContent).not.toContain('PRIVATE')
    await user.selectOptions(screen.getByLabelText('Repeat'), 'weekly')
    await user.click(screen.getByRole('button', { name: 'Preview dates' }))
    await screen.findByText('All dates are available.')
    await user.type(screen.getByLabelText('Your name'), 'Ada')
    await user.type(screen.getByLabelText('Email'), 'ada@example.invalid')
    await user.click(confirm())
    const link = await screen.findByRole<HTMLAnchorElement>('link', { name: 'Manage series' })
    expect(link.href).toBe(`${location.origin}/series/manage#${TOKEN}`)
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
    expect(api.to(`GET ${logoUrl}`)).toHaveLength(1)
    expect(api.to(`POST ${API}/booking-series`)).toHaveLength(1)
    expect(api.to(`POST ${API}/bookings`)).toHaveLength(0)
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('offers the fourth and last monthly rules when both match the first date', async () => {
    const user = userEvent.setup()
    const starts = '2026-11-24T14:00:00Z'
    const incoming = vi.fn<(body: SeriesPreviewInput) => void>()
    fakeApi({
      ...eventRoutes(EVENT_WITH_SERIES, [starts]),
      [`POST ${API}/series-preview`]: ({ body }) => {
        incoming(body as SeriesPreviewInput)
        return json(200, {
          ...full,
          rule: { pattern: 'monthly_weekday', ordinal: 'last', weekday: 2, count: 4 },
          canBook: false,
          seriesReason: 'no_common_host',
          occurrences: ['2026-11-24', '2026-12-29', '2027-01-26', '2027-02-23'].map(
            (date, index) => ({
              ordinal: index + 1,
              localStart: `${date}T09:00:00`,
              start: `${date}T14:00:00Z`,
              end: `${date}T14:30:00Z`,
              offset: '-05:00',
              available: true,
            }),
          ),
        })
      },
    })
    renderApp(PAGE)
    await user.selectOptions(await screen.findByLabelText('Repeat'), 'monthly_weekday')
    await user.selectOptions(screen.getByLabelText('Number of occurrences'), '4')
    await user.click(await screen.findByRole('button', { name: /November 24, available/ }))
    await user.click(screen.getByRole('button', { name: '9:00 AM' }))
    const ordinal = screen.getByLabelText('Monthly occurrence')
    expect(
      within(ordinal).getByRole('option', { name: 'Fourth weekday of the month' }),
    ).toBeTruthy()
    await user.selectOptions(ordinal, 'last')
    await user.click(screen.getByRole('button', { name: 'Preview dates' }))
    await screen.findByText(
      'No host is available for every date. Change your selection and check again.',
    )
    expect(incoming).toHaveBeenCalledWith({
      firstLocalStart: '2026-11-24T09:00:00.000-05:00',
      durationMinutes: EVENT.durationMinutes,
      rule: { pattern: 'monthly_weekday', ordinal: 'last', weekday: 2, count: 4 },
    })
    expect(confirm().disabled).toBe(true)
  })

  it.each([
    [/1:30 AM EDT/, FIRST, '-04:00'],
    [/1:30 AM EST/, SECOND_FOLD, '-05:00'],
  ])('previews the exact first slot chosen at %s', async (time, start, offset) => {
    const user = userEvent.setup()
    const incoming = vi.fn<(body: SeriesPreviewInput) => void>()
    fakeApi({
      ...eventRoutes(EVENT_WITH_SERIES, [FIRST, SECOND_FOLD]),
      [`POST ${API}/series-preview`]: ({ body }) => {
        incoming(body as SeriesPreviewInput)
        return json(200, {
          ...full,
          occurrences: [{ ...full.occurrences[0], start, offset }, full.occurrences[1]],
        })
      },
    })
    renderApp(PAGE)
    await chooseFirst(user, time)
    expect(confirm().disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Preview dates' }))
    await screen.findByText('All dates are available.')
    expect(incoming).toHaveBeenCalledWith({
      firstLocalStart: `2026-11-01T01:30:00.000${offset}`,
      durationMinutes: EVENT.durationMinutes,
      rule: { pattern: 'weekly', count: 2 },
    })
    expect(rows()).toHaveLength(2)
    expect(rows()[0]?.querySelector('time')?.dateTime).toBe(start)
    expect(within(rows()[0] as HTMLElement).getByText(`UTC${offset}`)).toBeTruthy()
    expect(confirm().disabled).toBe(false)
  })

  it('lists a partial result including gaps and blocks both submit paths', async () => {
    const user = userEvent.setup()
    env.zone = 'UTC'
    const create = vi.fn(() => json(500, {}))
    fakeApi({
      ...eventRoutes(EVENT_WITH_SERIES, [FIRST]),
      [`POST ${API}/series-preview`]: () =>
        json(200, {
          ...full,
          canBook: false,
          occurrences: [
            full.occurrences[0],
            {
              ordinal: 2,
              localStart: '2026-11-08T01:30:00',
              start: null,
              end: null,
              offset: null,
              available: false,
              reason: 'nonexistent_local_time',
            },
          ],
        }),
      [`POST ${API}/booking-series`]: create,
      [`POST ${API}/bookings`]: create,
    })
    renderApp(PAGE)
    await chooseFirst(user, '5:30 AM')
    await user.click(screen.getByRole('button', { name: 'Preview dates' }))
    await screen.findByText('Some dates are unavailable. Change your selection and check again.')
    expect(screen.getByText('Series time zone: America/New York')).toBeTruthy()
    expect(screen.getByText('Your time zone: UTC')).toBeTruthy()
    expect(rows()).toHaveLength(2)
    expect(rows()[0]?.textContent).toContain('5:30 AM')
    expect(rows()[1]?.querySelector('time')).toBeNull()
    expect(rows()[1]?.textContent).toContain('This time does not exist because the clocks change.')
    expect(confirm().disabled).toBe(true)
    await user.click(confirm())
    expect(create).not.toHaveBeenCalled()
  })

  it('requires a new preview after a conflict and keeps invitee details through unknown readiness', async () => {
    const user = userEvent.setup()
    const sent: CreateBookingSeries[] = []
    const preview = vi
      .fn()
      .mockReturnValueOnce(json(200, full))
      .mockReturnValueOnce(json(409, { error: 'calendar_sync_unavailable', message: 'PRIVATE' }))
      .mockImplementation(() => json(200, { ...full, eventRevision: 'revision-two' }))
    fakeApi({
      ...eventRoutes(EVENT_WITH_SERIES, [FIRST]),
      [`POST ${API}/series-preview`]: preview,
      [`POST ${API}/booking-series`]: ({ body }) => {
        sent.push(body as CreateBookingSeries)
        return json(409, { error: 'series_changed' })
      },
    })
    renderApp(PAGE)
    await chooseFirst(user, '1:30 AM')
    await user.click(screen.getByRole('button', { name: 'Preview dates' }))
    await screen.findByText('All dates are available.')
    await user.type(screen.getByLabelText('Your name'), 'Ada Lovelace')
    await user.type(screen.getByLabelText('Email'), 'ada@example.invalid')
    await user.click(confirm())
    await screen.findByText('The series preview changed. Check the dates again before booking.')
    expect(confirm().disabled).toBe(true)
    expect(screen.queryByText('Available', { exact: true })).toBeNull()
    expect(sent[0]?.expectedPreview).toMatchObject({ eventRevision: 'revision-one' })
    expect(sent[0]?.expectedPreview.occurrences[0]).not.toHaveProperty('available')

    await user.click(screen.getByRole('button', { name: 'Check dates again' }))
    await screen.findByText('We could not determine availability for this series. Try again.')
    expect(screen.queryByText('PRIVATE')).toBeNull()
    expect(confirm().disabled).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Check dates again' }))
    await screen.findByText('All dates are available.')
    expect(screen.getByLabelText<HTMLInputElement>('Email').value).toBe('ada@example.invalid')
    await user.click(confirm())
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]?.expectedPreview).toMatchObject({ eventRevision: 'revision-two' })
    expect(sent[1]?.invitee).toMatchObject({ name: 'Ada Lovelace', email: 'ada@example.invalid' })
  })
})
