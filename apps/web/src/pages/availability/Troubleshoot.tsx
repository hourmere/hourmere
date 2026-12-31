import { type FormEvent, useCallback, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { getActiveOrganizationMember } from '../../api/auth.ts'
import { api, unwrap } from '../../api/client.ts'
import { RequestError } from '../../api/errors.ts'
import { type EventType, loadEventTypes, loadProfile } from '../../api/resources.ts'
import { EventTypeSelect } from '../../components/EventTypeSelect.tsx'
import { ErrorSummary, Field, type FieldErrors } from '../../components/forms.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { TimeZonePicker } from '../../components/TimeZonePicker.tsx'
import { browserTimeZone, isKnownTimeZone, zoned } from '../../format.ts'
import { useLoad, usePageTitle } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { PATHS } from '../../paths.ts'
import { type Me, useMe } from '../../session.tsx'
import {
  classifyFailure,
  type Failure,
  needsZoneLabel,
  onlyOutsideHours,
  reasonHost,
  reasonText,
  type Troubleshooting,
  type TroubleshootSlot,
  troubleshootableEventTypes,
} from './troubleshoot-model.ts'

interface Request {
  eventTypeId: string
  date: string
  timeZone: string
}

/** Today's date in `timeZone`, as YYYY-MM-DD. */
export function todayIn(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: isKnownTimeZone(timeZone) ? timeZone : 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** The caller's roles in the team they act in; none in a personal space or without membership. */
async function teamRoles(me: Me, signal: AbortSignal): Promise<string[]> {
  if (me.organization.personal) return []
  try {
    const member = await getActiveOrganizationMember(signal)
    if (member.organizationId !== me.organization.id || member.userId !== me.user.id) return []
    return member.role.split(',').map((role) => role.trim())
  } catch (error) {
    if (error instanceof RequestError && error.status === 404) return []
    throw error
  }
}

export function TroubleshootPage() {
  const { t, ui } = useI18n()
  usePageTitle('Troubleshoot availability')
  const me = useMe()
  const loadSetup = useCallback(
    async (signal: AbortSignal) => {
      const [eventTypes, profile, roles] = await Promise.all([
        loadEventTypes(signal),
        loadProfile(signal),
        teamRoles(me, signal),
      ])
      return {
        ...troubleshootableEventTypes(
          eventTypes,
          { userId: me.user.id, personalSpace: me.organization.personal },
          roles,
        ),
        timeZone: profile?.timeZone ?? browserTimeZone(),
      }
    },
    [me],
  )
  const [setup, reload] = useLoad(loadSetup)
  return (
    <>
      <PageHeader
        title={t('Troubleshoot availability')}
        lede={t(
          'Pick an event type and a day to see which times can be booked, and why the others cannot.',
        )}
      >
        <Link to={PATHS.availability} className="button">
          {t('Back to availability')}
        </Link>
      </PageHeader>
      {setup.status === 'loading' && <PageSkeleton label="Loading event types…" />}
      {setup.status === 'error' && (
        <div className="alert alert-error" role="alert">
          <p>
            {t('Could not load your event types.')} {ui(setup.message)}
          </p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      )}
      {setup.status === 'ready' && setup.data.hiddenTeamTypes > 0 && (
        <p className="hint" data-testid="troubleshoot-hidden-team-types">
          {t(
            'Team event types are not listed: only team owners and admins can see why their times are unavailable.',
          )}
        </p>
      )}
      {setup.status === 'ready' &&
        (setup.data.offered.length === 0 ? (
          setup.data.hiddenTeamTypes === 0 && (
            <p className="alert alert-info">
              {t('There are no event types in this space to check.')}
            </p>
          )
        ) : (
          <TroubleshootForm eventTypes={setup.data.offered} timeZone={setup.data.timeZone} />
        ))}
    </>
  )
}

function TroubleshootForm({ eventTypes, timeZone }: { eventTypes: EventType[]; timeZone: string }) {
  const { t } = useI18n()
  const [params] = useSearchParams()
  const requested = params.get('eventTypeId')
  const initialZone = isKnownTimeZone(timeZone) ? timeZone : 'UTC'
  const [draft, setDraft] = useState<Request>(() => ({
    eventTypeId: eventTypes.some((event) => event.id === requested)
      ? (requested as string)
      : (eventTypes[0]?.id ?? ''),
    date: todayIn(initialZone),
    timeZone: initialZone,
  }))
  const [request, setRequest] = useState<Request | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [attempt, setAttempt] = useState(0)
  const set = (field: keyof Request, value: string) =>
    setDraft((current) => ({ ...current, [field]: value }))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next: FieldErrors = {}
    if (!validDate(draft.date)) next.date = 'Enter a valid date.'
    if (!isKnownTimeZone(draft.timeZone)) next.timeZone = 'Choose an IANA time zone.'
    setErrors(next)
    setAttempt((value) => value + 1)
    if (Object.keys(next).length === 0) setRequest({ ...draft })
  }
  return (
    <>
      <form onSubmit={submit} noValidate className="form-layout">
        <div className="panel stack">
          <ErrorSummary
            errors={errors}
            attempt={attempt}
            labels={{ date: 'Date', timeZone: 'Time zone' }}
          />
          <div className="form-grid">
            <EventTypeSelect
              id="eventTypeId"
              eventTypes={eventTypes}
              value={draft.eventTypeId}
              onChange={(value) => set('eventTypeId', value)}
            />
            <Field id="date" className="form-span-3" label={t('Date')} error={errors.date}>
              {(control) => (
                <input
                  {...control}
                  type="date"
                  value={draft.date}
                  onChange={(event) => set('date', event.target.value)}
                />
              )}
            </Field>
            <Field
              id="timeZone"
              className="form-span-3"
              label={t('Time zone')}
              error={errors.timeZone}
            >
              {(control) => (
                <TimeZonePicker
                  control={control}
                  value={draft.timeZone}
                  onChange={(value) => set('timeZone', value)}
                />
              )}
            </Field>
          </div>
          <div>
            <button type="submit" className="button button-primary">
              {t('Check this day')}
            </button>
          </div>
        </div>
      </form>
      {request && <TroubleshootResult key={JSON.stringify(request)} request={request} />}
    </>
  )
}

type Outcome = { ok: true; data: Troubleshooting } | { ok: false; failure: Failure }

function TroubleshootResult({ request }: { request: Request }) {
  const { t, ui } = useI18n()
  const load = useCallback(
    async (signal: AbortSignal): Promise<Outcome> => {
      try {
        const data = await unwrap(
          api.GET('/api/v1/event-types/{id}/availability-troubleshooting', {
            params: {
              path: { id: request.eventTypeId },
              query: { date: request.date, timeZone: request.timeZone },
            },
            signal,
          }),
        )
        return { ok: true, data }
      } catch (error) {
        const failure = classifyFailure(error)
        if (failure.kind === 'error') throw error
        return { ok: false, failure }
      }
    },
    [request],
  )
  const [state, reload] = useLoad(load)
  if (state.status === 'loading') return <PageSkeleton label="Checking this day…" />
  if (state.status === 'error')
    return (
      <div className="alert alert-error" role="alert">
        <p>
          {t('Could not check this day.')} {ui(state.message)}
        </p>
        <button type="button" className="button" onClick={reload}>
          {t('Try again')}
        </button>
      </div>
    )
  if (!state.data.ok) {
    const { failure } = state.data
    if (failure.kind === 'no_access')
      return (
        <p className="alert alert-info" data-testid="troubleshoot-no-access">
          {t(
            'You cannot troubleshoot this event type with your current access. Only its owner, or a team owner or admin, can see why times are unavailable.',
          )}
        </p>
      )
    if (failure.kind === 'calendars_unreadable')
      return (
        <div className="alert alert-info" role="status">
          <p>
            {t(
              'Connected calendars could not be read just now, so this day cannot be explained yet. Try again shortly.',
            )}
          </p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      )
    if (failure.kind === 'location_unavailable')
      return (
        <p className="alert alert-info">
          {t(
            'The default location of this event type cannot be offered right now, so no times can be checked.',
          )}
        </p>
      )
    return (
      <p className="alert alert-error" role="alert">
        {failure.kind === 'invalid' && failure.code === 'range_too_long'
          ? t('This day has too many possible start times to check at once.')
          : t('This day could not be checked. Check the date and time zone.')}
      </p>
    )
  }
  return <DayReport data={state.data.data} />
}

function DayReport({ data }: { data: Troubleshooting }) {
  const { t, locale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const [hideOutside, setHideOutside] = useState(true)
  const format = zoned(data.timeZone, locale, clock)
  const available = data.slots.filter((slot) => slot.status === 'available').length
  const hidden = hideOutside ? data.slots.filter(onlyOutsideHours).length : 0
  const shown = hideOutside ? data.slots.filter((slot) => !onlyOutsideHours(slot)) : data.slots
  return (
    <section className="panel stack" aria-labelledby="troubleshoot-day">
      <h2 id="troubleshoot-day">{format.longDate(data.rangeStart)}</h2>
      <p>
        {t('{available} of {total} possible times can be booked. Times are shown in {zone}.', {
          available,
          total: data.slots.length,
          zone: data.timeZone,
        })}
      </p>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={hideOutside}
          onChange={(event) => setHideOutside(event.target.checked)}
        />
        {t('Hide times that are only outside the available hours')}
      </label>
      {hidden > 0 && (
        <p className="hint">
          {t('{count} times outside the available hours are hidden.', { count: hidden })}
        </p>
      )}
      {data.slots.length === 0 ? (
        <p>{t('There are no possible start times on this day.')}</p>
      ) : (
        <ul className="card-list" aria-label={t('Times on this day')}>
          {shown.map((slot) => (
            <li key={`${slot.start}/${slot.end}`} className="card-item">
              <SlotRow slot={slot} data={data} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** "1:00 AM EDT – 1:00 AM EST": both ends carry their zone name on clock-change days. */
function zonedTimeRange(
  timeZone: string,
  locale: string,
  start: string,
  end: string,
  clock: ClockPreference,
): string {
  const time = dateTimeFormatter(
    locale,
    { timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
    clock,
    'chinese-24h',
  )
  const separator = locale.startsWith('zh') ? '–' : ' – '
  return `${time.format(new Date(start))}${separator}${time.format(new Date(end))}`
}

function SlotRow({ slot, data }: { slot: TroubleshootSlot; data: Troubleshooting }) {
  const { t, locale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const format = zoned(data.timeZone, locale, clock)
  return (
    <div className="card-main">
      <h3 className="card-title">
        {needsZoneLabel(data.timeZone, data.rangeStart, data.rangeEnd, slot.start, slot.end)
          ? zonedTimeRange(data.timeZone, locale, slot.start, slot.end, clock)
          : format.timeRange(slot.start, slot.end)}
        {slot.status === 'available' ? (
          <span className="badge badge-success">{t('Bookable')}</span>
        ) : (
          <span className="badge">{t('Not bookable')}</span>
        )}
      </h3>
      {slot.reasons.length > 0 && (
        <ul className="troubleshoot-reasons">
          {slot.reasons.map((reason) => {
            const host = reasonHost(reason, data.hosts)
            const partial = reason.start !== slot.start || reason.end !== slot.end
            return (
              <li key={`${reason.code}/${reason.hostUserId ?? ''}/${reason.start}/${reason.end}`}>
                {host.kind === 'named' && <strong>{t('{name}:', { name: host.name })}</strong>}
                {host.kind === 'unnamed' && <strong>{t('A team host:')}</strong>}
                {host.kind !== 'none' && !locale.startsWith('zh') && ' '}
                {t(reasonText(reason.code))}
                {partial && (
                  <span className="muted">
                    {' '}
                    {t('(affects {range})', { range: format.timeRange(reason.start, reason.end) })}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

import { useAdminTimePreferences } from '../../admin-time-preferences.ts'
import { type ClockPreference, dateTimeFormatter } from '../../time-preferences.ts'
