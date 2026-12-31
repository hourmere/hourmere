import { formattingLocale, interfaceLanguage } from '@hourmere/core/language'
import { type FormEvent, useCallback, useId, useState } from 'react'
import { api, type Schemas, unwrap } from '../api/client.ts'
import { ENTITLEMENT_DENIED, isEntitlementDenied, RequestError } from '../api/errors.ts'
import { loadProfile } from '../api/resources.ts'
import { describedBy, ErrorSummary, Field, type FieldErrors } from '../components/forms.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PageSkeleton } from '../components/PageSkeleton.tsx'
import { TeamPageContext } from '../components/TeamPageContext.tsx'
import { TimeZonePicker } from '../components/TimeZonePicker.tsx'
import { EntitlementHint, useEntitlementDenied } from '../EntitlementHint.tsx'
import { isKnownTimeZone } from '../format.ts'
import { useLoad, usePageTitle } from '../hooks.ts'
import { InterfaceScope, LanguageSwitcher, useI18n } from '../i18n/runtime.tsx'
import { BookingActionCharts } from './BookingActionCharts.tsx'

interface Filters {
  startDate: string
  endDate: string
  timeZone: string
}

/** Date-only arithmetic uses UTC; the reporting time zone decides only what 'today' means. */
export function initialActivityFilters(timeZone: string, now = new Date()): Filters {
  if (!isKnownTimeZone(timeZone)) timeZone = 'UTC'
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? ''
  const endDate = `${part('year')}-${part('month')}-${part('day')}`
  const start = new Date(`${endDate}T00:00:00Z`)
  start.setUTCDate(start.getUTCDate() - 29)
  return { startDate: start.toISOString().slice(0, 10), endDate, timeZone }
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** Keep each endpoint together while retaining the locale's shared range punctuation. */
function reportDateRange(format: Intl.DateTimeFormat, start: string, end: string) {
  const groups: Pick<Intl.DateTimeRangeFormatPart, 'source' | 'value'>[] = []
  if (start === end)
    return [{ source: 'startRange' as const, value: format.format(new Date(start)) }]
  for (const { source, value } of format.formatRangeToParts(new Date(start), new Date(end))) {
    const previous = groups.at(-1)
    if (previous?.source === source) previous.value += value
    else groups.push({ source, value })
  }
  return groups
}

export function AnalyticsPage() {
  return (
    <InterfaceScope surface="public">
      <AnalyticsContent />
    </InterfaceScope>
  )
}

function AnalyticsContent() {
  const { locale, t, ui } = useI18n()

  usePageTitle('Booking activity')
  const denied = useEntitlementDenied(['team.analytics'])
  const [profile, reload] = useLoad(loadProfile)
  return (
    <div className="analytics-page" lang={locale}>
      <PageHeader
        title={t('Booking activity')}
        context={<TeamPageContext />}
        lede={t('Counted by the day each action happened, not by the meeting date.')}
      />
      {profile.status === 'loading' && <PageSkeleton label="Loading reporting preferences…" />}
      {profile.status === 'error' && (
        <div className="alert alert-error" role="alert">
          <p>
            {t('Could not load reporting preferences.')} {ui(profile.message)}
          </p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      )}
      {denied ? (
        <EntitlementHint keys={['team.analytics']} />
      ) : (
        profile.status === 'ready' && <ActivityForm timeZone={profile.data?.timeZone ?? 'UTC'} />
      )}
    </div>
  )
}

function ActivityForm({ timeZone }: { timeZone: string }) {
  const { t } = useI18n()
  const datesHint = useId()

  const [filters, setFilters] = useState(() => initialActivityFilters(timeZone))
  const [draft, setDraft] = useState(filters)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [attempt, setAttempt] = useState(0)
  const set = (field: keyof Filters, value: string) =>
    setDraft((current) => ({ ...current, [field]: value }))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next: FieldErrors = {}
    if (!validDate(draft.startDate)) next.startDate = 'Enter a valid start date.'
    if (!validDate(draft.endDate)) next.endDate = 'Enter a valid end date.'
    if (!next.startDate && !next.endDate) {
      const days =
        (Date.parse(`${draft.endDate}T00:00:00Z`) - Date.parse(`${draft.startDate}T00:00:00Z`)) /
        86_400_000
      if (days < 0 || days >= 90)
        next.endDate = 'Choose at most 90 calendar days, with the end on or after the start.'
    }
    if (!isKnownTimeZone(draft.timeZone)) next.timeZone = 'Choose an IANA time zone.'
    setErrors(next)
    setAttempt((value) => value + 1)
    if (Object.keys(next).length === 0) setFilters({ ...draft })
  }
  return (
    <>
      <form onSubmit={submit} noValidate className="panel stack analytics-filters">
        <ErrorSummary
          errors={errors}
          attempt={attempt}
          labels={{ startDate: 'Start date', endDate: 'End date', timeZone: 'Reporting time zone' }}
        />
        <div className="analytics-date-range">
          <Field id="startDate" label={t('Start date')} error={errors.startDate}>
            {(control) => (
              <input
                {...control}
                aria-describedby={describedBy(control['aria-describedby'], datesHint)}
                type="date"
                value={draft.startDate}
                onChange={(event) => set('startDate', event.target.value)}
              />
            )}
          </Field>
          <Field id="endDate" label={t('End date')} error={errors.endDate}>
            {(control) => (
              <input
                {...control}
                aria-describedby={describedBy(control['aria-describedby'], datesHint)}
                type="date"
                value={draft.endDate}
                onChange={(event) => set('endDate', event.target.value)}
              />
            )}
          </Field>
        </div>
        <p id={datesHint} className="hint">
          {t('Both dates are included, up to 90 local days.')}
        </p>
        <div className="analytics-date-range">
          <Field id="timeZone" label={t('Reporting time zone')} error={errors.timeZone}>
            {(control) => (
              <TimeZonePicker
                control={control}
                value={draft.timeZone}
                onChange={(value) => set('timeZone', value)}
              />
            )}
          </Field>
          <LanguageSwitcher documentLanguage={false} />
        </div>
        <button type="submit" className="button button-primary">
          {t('Update report')}
        </button>
      </form>
      <ActivityReport key={JSON.stringify(filters)} filters={filters} />
    </>
  )
}

function ActivityReport({ filters }: { filters: Filters }) {
  const { t, ui, locale, formatLocale } = useI18n()
  const tableId = useId()

  const load = useCallback(
    async (signal: AbortSignal): Promise<Schemas['BookingActivity'] | 'entitlement' | null> => {
      try {
        return await unwrap(
          api.GET('/api/v1/analytics/bookings', { params: { query: filters }, signal }),
        )
      } catch (error) {
        if (isEntitlementDenied(error)) return 'entitlement'
        if (error instanceof RequestError && error.status === 403) return null
        throw error
      }
    },
    [filters],
  )
  const [report, reload] = useLoad(load)
  if (report.status === 'loading') return <PageSkeleton label="Loading booking activity…" />
  if (report.status === 'error')
    return (
      <div className="alert alert-error" role="alert">
        <p>
          {t('Could not load booking activity.')} {ui(report.message)}
        </p>
        <button type="button" className="button" onClick={reload}>
          {t('Try again')}
        </button>
      </div>
    )
  if (report.data === 'entitlement')
    return (
      <p role="status" className="hint">
        {t(ENTITLEMENT_DENIED)}
      </p>
    )
  if (report.data === null)
    return (
      <p className="alert alert-info">
        {t(
          'Booking activity is available to personal account owners and team owners or admins. Your current team role does not permit this report.',
        )}
      </p>
    )
  const data = report.data
  // Implicit English may use regional English conventions from the browser.
  const displayLocale =
    formatLocale ??
    (interfaceLanguage(navigator.language) === locale
      ? navigator.language
      : formattingLocale(locale))
  const number = new Intl.NumberFormat(displayLocale)
  // The API has already assigned these calendar dates in the reporting time zone.
  const date = new Intl.DateTimeFormat(displayLocale, { dateStyle: 'medium', timeZone: 'UTC' })
  const formatDate = (label: string) => date.format(new Date(label))
  const rangeParts = reportDateRange(date, data.startDate, data.endDate)
  const range = rangeParts.map(({ value }) => value).join('')
  return (
    <section className="panel stack analytics-summary" aria-labelledby="activity-summary">
      <h2 id="activity-summary">
        {rangeParts.map(({ source, value }) =>
          source === 'shared' ? (
            value
          ) : (
            <time
              key={`${source}-${value}`}
              className="nowrap"
              dateTime={source === 'startRange' ? data.startDate : data.endDate}
            >
              {value}
            </time>
          ),
        )}
      </h2>
      <p>{t('Reporting time zone: {0}.', { '0': data.timeZone })}</p>
      <dl className="metric-cards">
        <div>
          <dt>{t('Bookings created')}</dt>
          <dd>{number.format(data.totals.created)}</dd>
        </div>
        <div>
          <dt>{t('Reschedules')}</dt>
          <dd>{number.format(data.totals.rescheduled)}</dd>
        </div>
        <div>
          <dt>{t('Cancellations')}</dt>
          <dd>{number.format(data.totals.cancelled)}</dd>
        </div>
        <div>
          <dt>{t('No-shows')}</dt>
          <dd>{data.totals.noShows == null ? '—' : number.format(data.totals.noShows)}</dd>
        </div>
      </dl>
      <details className="disclosure">
        <summary>{t('How these numbers are counted')}</summary>
        <p className="hint">
          {t(
            'Creations count the initial booking once. Reschedules count each move. Cancellations exclude the old booking withdrawn during a move. These are activity counts, without visitor or conversion tracking.',
          )}{' '}
          {t(
            'No-shows count each attendee currently marked as a no-show, by the meeting date, on bookings that are still confirmed.',
          )}
        </p>
      </details>
      <BookingActionCharts
        report={data}
        tableId={tableId}
        displayLocale={displayLocale}
        range={range}
      />
      <div className="table-container">
        <table className="table table-analytics" id={tableId} tabIndex={-1}>
          <caption className="analytics-caption">{t('Daily booking activity')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('Date')}</th>
              <th scope="col">{t('Bookings created')}</th>
              <th scope="col">{t('Reschedules')}</th>
              <th scope="col">{t('Cancellations')}</th>
              <th scope="col">{t('No-shows')}</th>
            </tr>
          </thead>
          <tbody>
            {data.data.map((day) => (
              <tr key={day.date}>
                <th scope="row" data-label={t('Date')} className="nowrap">
                  <time dateTime={day.date}>{formatDate(day.date)}</time>
                </th>
                <td data-label={t('Bookings created')} className="nowrap">
                  <div className="table-value">{number.format(day.created)}</div>
                </td>
                <td data-label={t('Reschedules')} className="nowrap">
                  <div className="table-value">{number.format(day.rescheduled)}</div>
                </td>
                <td data-label={t('Cancellations')} className="nowrap">
                  <div className="table-value">{number.format(day.cancelled)}</div>
                </td>
                <td data-label={t('No-shows')} className="nowrap">
                  <div className="table-value">
                    {day.noShows == null ? '—' : number.format(day.noShows)}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
