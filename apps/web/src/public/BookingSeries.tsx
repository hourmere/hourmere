import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { usePageTitle } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import type { UiText } from '../i18n/translate.ts'
import { type ClockPreference, dateTimeFormatter } from '../time-preferences.ts'
import {
  type BookingSeriesCreation,
  type BookingSeriesPreview,
  codeOf,
  failureMessage,
  type PublicEventType,
  PublicRequestError,
  previewBookingSeries,
  type SeriesPreviewInput,
} from './api.ts'
import { daysInMonth, toDateKey, weekdayOf } from './calendar.ts'
import { useBookingFrame } from './embed-context.ts'
import { FocusHeading, PublicLayout } from './PublicLayout.tsx'
import { offsetAt, offsetLabel, wallTime, zoneName } from './time.ts'
import { useVisitorTimePreferences } from './VisitorTimePreferences.tsx'

type Recurrence = NonNullable<PublicEventType['recurrence']>
type Pattern = Recurrence['allowedPatterns'][number]

const patterns = {
  weekly: 'Weekly',
  fortnightly: 'Every two weeks',
  monthly_weekday: 'Monthly by weekday',
} as const satisfies Record<Pattern, string>

export interface SeriesSelection {
  pattern: Pattern | ''
  count: number
  lastWeekday: boolean
}

function monthlyPosition(wall: ReturnType<typeof wallTime>) {
  return {
    week: Math.ceil(wall.day / 7),
    last: wall.day + 7 > daysInMonth(wall),
  }
}

export function seriesPreviewInput(
  selection: SeriesSelection & { pattern: Pattern },
  start: string,
  zone: string,
  durationMinutes: number,
): SeriesPreviewInput {
  const instant = Date.parse(start)
  const local = new Date(instant + offsetAt(instant, zone)).toISOString().slice(0, -1)
  const firstLocalStart = `${local}${offsetLabel(zone, instant).slice(3)}`
  const { pattern, count, lastWeekday } = selection
  if (pattern !== 'monthly_weekday') {
    return { firstLocalStart, durationMinutes, rule: { pattern, count } }
  }
  const wall = wallTime(instant, zone)
  const { week, last } = monthlyPosition(wall)
  const ordinal = week > 4 || (last && lastWeekday) ? 'last' : ([1, 2, 3, 4] as const)[week - 1]
  return {
    firstLocalStart,
    durationMinutes,
    rule: { pattern, count, ordinal, weekday: weekdayOf(toDateKey(wall)) || 7 },
  }
}

export function BookingSeriesOptions({
  recurrence,
  selection,
  start,
  disabled,
  onChange,
}: {
  recurrence: Recurrence
  selection: SeriesSelection
  start?: string | undefined
  disabled: boolean
  onChange: (selection: SeriesSelection) => void
}) {
  const { t, formatLocale, locale } = useI18n()
  const id = useId()
  const numbers = new Intl.NumberFormat(formatLocale ?? locale)
  const monthly =
    selection.pattern === 'monthly_weekday' && start
      ? monthlyPosition(wallTime(Date.parse(start), recurrence.timeZone))
      : null
  return (
    <div className="series-options">
      <div className="field">
        <label htmlFor={`${id}-repeat`}>{t('Repeat')}</label>
        <select
          id={`${id}-repeat`}
          value={selection.pattern}
          disabled={disabled}
          onChange={(event) => {
            const pattern = recurrence.allowedPatterns.find((item) => item === event.target.value)
            onChange({ ...selection, pattern: pattern ?? '' })
          }}
        >
          <option value="">{t('Does not repeat')}</option>
          {recurrence.allowedPatterns.map((pattern) => (
            <option key={pattern} value={pattern}>
              {t(patterns[pattern])}
            </option>
          ))}
        </select>
      </div>
      {selection.pattern && (
        <div className="field">
          <label htmlFor={`${id}-count`}>{t('Number of occurrences')}</label>
          <select
            id={`${id}-count`}
            value={selection.count}
            disabled={disabled}
            onChange={(event) => onChange({ ...selection, count: Number(event.target.value) })}
          >
            {Array.from({ length: recurrence.maxOccurrences - 1 }, (_, index) => index + 2).map(
              (count) => (
                <option key={count} value={count}>
                  {numbers.format(count)}
                </option>
              ),
            )}
          </select>
        </div>
      )}
      {monthly?.week === 4 && monthly.last && (
        <div className="field">
          <label htmlFor={`${id}-monthly`}>{t('Monthly occurrence')}</label>
          <select
            id={`${id}-monthly`}
            value={selection.lastWeekday ? 'last' : 'fourth'}
            disabled={disabled}
            onChange={(event) =>
              onChange({ ...selection, lastWeekday: event.target.value === 'last' })
            }
          >
            <option value="fourth">{t('Fourth weekday of the month')}</option>
            <option value="last">{t('Last weekday of the month')}</option>
          </select>
        </div>
      )}
    </div>
  )
}

type PreviewState =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; request: SeriesPreviewInput; preview: BookingSeriesPreview }
  | { status: 'stale' | 'error'; message: UiText; preview?: BookingSeriesPreview }

export const unknownSeriesAvailability =
  'We could not determine availability for this series. Try again.'

export function useSeriesPreview(handle: string, slug: string, team: boolean) {
  const [state, setState] = useState<PreviewState>({ status: 'idle' })
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  const reset = useCallback(() => {
    pending.current?.abort()
    setState({ status: 'idle' })
  }, [])

  function invalidate(status: 'stale' | 'error', message: UiText) {
    setState((current) => ({
      status,
      message,
      ...('preview' in current && current.preview && { preview: current.preview }),
    }))
  }

  async function check(buildRequest: (signal: AbortSignal) => Promise<SeriesPreviewInput | null>) {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setState({ status: 'loading' })
    let requestBuilt = false
    try {
      const request = await buildRequest(controller.signal)
      if (controller.signal.aborted) return
      if (!request) {
        reset()
        return
      }
      requestBuilt = true
      const preview = await previewBookingSeries(handle, slug, team, request, controller.signal)
      if (!controller.signal.aborted) setState({ status: 'ready', request, preview })
    } catch (error) {
      if (controller.signal.aborted) return
      const code = codeOf(error)
      const policyRefused =
        code === 'invalid_recurrence' ||
        code === 'invalid_duration' ||
        code === 'recurrence_not_supported'
      const message = policyRefused
        ? 'This series cannot be previewed with those choices. Change your selection and try again.'
        : error instanceof PublicRequestError && error.status === 429
          ? failureMessage(error)
          : unknownSeriesAvailability
      setState({
        status: policyRefused || (!requestBuilt && state.status === 'stale') ? 'stale' : 'error',
        message,
      })
    }
  }

  return { state, check, reset, invalidate }
}

function occurrenceMessage(date: BookingSeriesPreview['occurrences'][number]) {
  if (date.available) return 'Available'
  if (date.reason === 'nonexistent_local_time')
    return 'This time does not exist because the clocks change.'
  if (date.reason === 'outside_booking_window') return 'This date is outside the booking window.'
  return 'Unavailable'
}

function seriesDateTime(
  locale: string,
  timeZone: string,
  clock: ClockPreference,
  showZone = false,
) {
  return dateTimeFormatter(
    locale,
    {
      calendar: 'gregory',
      timeZone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      ...(showZone && { timeZoneName: 'short' }),
    },
    clock,
    'chinese-24h',
  )
}

export function BookingSeriesPreviewPanel({
  id,
  state,
  locale,
  timeZone,
  submitting,
  onCheck,
}: {
  id: string
  state: PreviewState
  locale: string
  timeZone: string
  submitting: boolean
  onCheck: () => void
}) {
  const { t, ui } = useI18n()
  const { clock } = useVisitorTimePreferences()
  const preview = 'preview' in state ? state.preview : undefined
  const localFormat = seriesDateTime(locale, 'UTC', clock)
  const visitorFormat = seriesDateTime(locale, timeZone, clock, true)
  return (
    <section className="series-preview" aria-label={t('Series dates')}>
      <p id={id} role="status">
        {state.status === 'loading' && t('Checking series dates…')}
        {(state.status === 'stale' || state.status === 'error') && ui(state.message)}
        {state.status === 'ready' &&
          t(
            state.preview.canBook
              ? 'All dates are available.'
              : state.preview.seriesReason === 'no_common_host'
                ? 'No host is available for every date. Change your selection and check again.'
                : 'Some dates are unavailable. Change your selection and check again.',
          )}
      </p>
      {preview && (
        <>
          <p>{t('Series time zone: {zone}', { zone: zoneName(preview.timeZone) })}</p>
          {timeZone !== preview.timeZone && (
            <p>{t('Your time zone: {zone}', { zone: zoneName(timeZone) })}</p>
          )}
          <ol aria-label={t('Series dates')}>
            {preview.occurrences.map((date) => {
              // Interpret the server's wall time as UTC for formatting only, including DST gaps.
              const local = Date.parse(`${date.localStart}Z`)
              const label = localFormat.format(local)
              const start = date.start === null ? null : Date.parse(date.start)
              return (
                <li key={date.ordinal}>
                  {date.start ? <time dateTime={date.start}>{label}</time> : label}
                  {date.offset && (
                    <>
                      {' '}
                      <span className="time-offset">UTC{date.offset}</span>
                    </>
                  )}
                  {start !== null && timeZone !== preview.timeZone && (
                    <div className="muted">{visitorFormat.format(start)}</div>
                  )}
                  {state.status === 'ready' && <div>{t(occurrenceMessage(date))}</div>}
                </li>
              )
            })}
          </ol>
        </>
      )}
      {!(state.status === 'ready' && state.preview.canBook) && (
        <button
          type="button"
          className="button"
          disabled={submitting || state.status === 'loading'}
          onClick={onCheck}
        >
          {t(state.status === 'idle' ? 'Preview dates' : 'Check dates again')}
        </button>
      )}
    </section>
  )
}

export function BookingSeriesConfirmation({
  result,
  event,
  timeZone,
  locale,
}: {
  result: BookingSeriesCreation
  event: Pick<PublicEventType, 'title' | 'branding' | 'hideAttribution'>
  timeZone: string
  locale: string
}) {
  const { t } = useI18n()
  const { clock } = useVisitorTimePreferences()
  const bookingFrame = useBookingFrame()
  const visitorFormat = seriesDateTime(locale, timeZone, clock, true)
  usePageTitle('Series confirmed')
  return (
    <PublicLayout branding={event.branding} hideAttribution={event.hideAttribution} timeDisplay>
      <section className="card public-card series-confirmation">
        <FocusHeading>{t('Series confirmed')}</FocusHeading>
        <p className="user-content" dir="auto">
          {event.title}
        </p>
        <ol aria-label={t('Series dates')}>
          {result.occurrences.map(({ ordinal, start, status }) => (
            <li key={ordinal}>
              <time dateTime={start}>{visitorFormat.format(Date.parse(start))}</time>
              {status === 'cancelled' && <div>{t('Cancelled booking')}</div>}
            </li>
          ))}
        </ol>
        {result.manageToken && (
          <a
            className="button"
            target={bookingFrame ? '_blank' : undefined}
            rel={bookingFrame ? 'noopener noreferrer' : undefined}
            href={`/series/manage#${encodeURIComponent(result.manageToken)}`}
          >
            {t('Manage series')}
          </a>
        )}
        {result.replayed && !result.manageToken && (
          <p>{t('Check your confirmation email for the link to manage your series.')}</p>
        )}
      </section>
    </PublicLayout>
  )
}
