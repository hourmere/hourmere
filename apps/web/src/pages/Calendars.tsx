import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { api, type Schemas, unwrap } from '../api/client.ts'
import { errorMessage } from '../api/errors.ts'
import { loadProfile, loadSchedules } from '../api/resources.ts'
import { goTo } from '../browser.ts'
import { BreakableText } from '../components/BreakableText.tsx'
import { ConfirmAction } from '../components/ConfirmAction.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PageSkeleton } from '../components/PageSkeleton.tsx'
import { SetupGuideLink } from '../components/SetupGuideLink.tsx'
import { useLoad, useMounted, usePageTitle } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { type MessageKey, msg, type UiText } from '../i18n/translate.ts'
import { PATHS } from '../paths.ts'
import { zoneName } from '../public/time.ts'
import { leavesPage } from '../unsaved-changes.tsx'
import { CalDavConnect } from './CalDavConnect.tsx'

type Connection = Schemas['CalendarConnection']
type Calendar = Connection['calendars'][number]
const load = async (signal: AbortSignal) => {
  const [connections, profile] = await Promise.all([
    unwrap(api.GET('/api/v1/calendar-connections', { signal })),
    loadProfile(signal).catch((err: unknown) => {
      if (signal.aborted) throw err
      return undefined
    }),
  ])
  const schedules = connections.data.some(
    (connection) =>
      connection.provider === 'google' &&
      connection.calendars.some((calendar) => calendar.timeZone),
  )
    ? await loadSchedules(signal).catch((err: unknown) => {
        if (signal.aborted) throw err
        return []
      })
    : []
  return {
    ...connections,
    defaultScheduleZone: schedules.find((schedule) => schedule.isDefault)?.timeZone,
    hasProfile: profile !== null && profile !== undefined,
    profileUnavailable: profile === undefined,
  }
}
const loadInstance = (signal: AbortSignal) => unwrap(api.GET('/api/v1/instance', { signal }))
const outcomes = {
  connected:
    '{0} Calendar connected. Your calendar list is ready. Review the account status below to confirm which account connected.',
  denied: '{0} Calendar was not connected because you cancelled authorization.',
  invalid_state: 'This connection attempt expired or was already used. Start again.',
  permissions_missing:
    '{0} did not grant the requested access. Connect again and allow the requested permissions.',
  needs_reauth: '{0} did not provide continuing access. Connect again to try again.',
  provider_unavailable: '{0} Calendar could not be reached. Try connecting again shortly.',
  session_required: 'Sign in again, then start a new calendar connection.',
} as const
const providerName = (connection: Connection) =>
  connection.provider === 'caldav'
    ? 'CalDAV'
    : connection.provider === 'microsoft'
      ? 'Microsoft'
      : 'Google'
const needsReconnect = (connection: Connection) =>
  connection.status !== 'active' ||
  connection.lastError === 'needs_reauth' ||
  (connection.provider === 'microsoft' &&
    (!connection.syncAuthorized || connection.lastError === 'permissions_missing'))
const needsSyncPermission = (connection: Connection) =>
  connection.provider === 'google' &&
  (!connection.syncAuthorized ||
    (connection.lastError === 'permissions_missing' &&
      connection.calendars.some(
        (calendar) => calendar.checkConflicts && calendar.syncError === 'permissions_missing',
      )))
const needsPermissionReview = (connection: Connection) =>
  connection.provider === 'google' && connection.lastError === 'permissions_missing'
const needsMicrosoftWritePermission = (connection: Connection) =>
  connection.provider === 'microsoft' &&
  (connection.writeAuthorized === false ||
    connection.calendars.some((calendar) => calendar.writebackError === 'permissions_missing'))
const recoveryLabel = (connection: Connection): UiText =>
  needsReconnect(connection) || needsMicrosoftWritePermission(connection)
    ? msg('Reconnect {0} Calendar', { '0': providerName(connection) })
    : needsSyncPermission(connection)
      ? 'Enable calendar synchronization'
      : 'Restore calendar permissions'
const accountHint = (connection: Connection): UiText =>
  connection.accountEmail
    ? msg(
        'Choose {0} on the {1} authorization page. Connecting a different account will not restore this one.',
        { '0': connection.accountEmail, '1': providerName(connection) },
      )
    : msg('Choose the original account on the {0} authorization page.', {
        '0': providerName(connection),
      })
const syncSummary = (connection: Connection, providerEnabled: boolean): UiText => {
  if (connection.provider === 'microsoft' && needsReconnect(connection))
    return 'Paused until you reconnect this account.'
  if (!connection.syncAuthorized) return 'Not enabled — calendar list only.'
  if (connection.status !== 'active') return 'Paused until you reconnect this account.'
  if (!providerEnabled) return 'Unavailable on this instance.'
  const selected = connection.calendars.filter((calendar) => calendar.checkConflicts)
  if (
    (connection.provider === 'caldav' && connection.lastError) ||
    selected.some((calendar) => calendar.syncError || calendar.available === false)
  )
    return 'Synchronization needs attention. Review the failed calendars below.'
  if (selected.some((calendar) => !calendar.lastSyncedAt))
    return 'Synchronization is not ready for selected calendars yet.'
  if (!selected.length) return 'No calendars selected for conflict checks.'
  return 'Latest synchronization of selected conflict calendars succeeded.'
}
const noticeFor = (search: URLSearchParams): UiText | null => {
  const code = search.get('connection')
  return code && Object.hasOwn(outcomes, code)
    ? msg(outcomes[code as keyof typeof outcomes], {
        '0': search.get('provider') === 'microsoft' ? 'Microsoft' : 'Google',
      })
    : null
}

const writableCalendar = (provider: Connection['provider'], calendar: Calendar) =>
  calendar.accessRole === 'owner' || (provider === 'caldav' && calendar.accessRole === 'writer')

function removedCalendarMessage(provider: Connection['provider'], selected: boolean): MessageKey {
  if (provider === 'google')
    return selected
      ? 'This Google calendar is no longer available. Booking times stay unavailable while it is selected. Refresh the calendar list. If the calendar is still missing, clear this selection and choose a calendar again.'
      : 'This Google calendar is no longer available. Refresh the calendar list and choose a calendar again.'
  if (provider === 'microsoft' && selected)
    return 'Microsoft no longer lists this calendar. Booking times stay unavailable while it is selected. Refresh the calendar list or clear the selection.'
  return 'This calendar is no longer available. Refresh the calendar list.'
}

const writebackMessages = {
  calendar_removed: 'This calendar is no longer available. Refresh the calendar list.',
  calendar_unavailable:
    'Microsoft Calendar could not write to this calendar. Check its access in Outlook.',
  needs_reauth: 'Reconnect Microsoft Calendar to restore access.',
  permissions_missing: 'Reconnect Microsoft Calendar and allow the requested permissions.',
  provider_unavailable: 'Microsoft Calendar could not be reached. Try again shortly.',
  rate_limited: 'Microsoft Calendar has limited requests temporarily.',
  outcome_unknown: 'Hourmere could not confirm the latest change to the Outlook booking copy.',
  event_conflict:
    'Microsoft reported a conflict with the booking copy. Check the calendar in Outlook.',
} as const

export function CalendarsPage() {
  const { t, text, ui, formatLocale: displayLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const syncTimestamp = dateTimeFormatter(
    displayLocale,
    {
      calendar: 'gregory',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    },
    clock,
  )

  usePageTitle('Calendars')
  const [state, reload] = useLoad(load)
  const [instance, reloadInstance] = useLoad(loadInstance)
  const [search, setSearch] = useSearchParams()
  const [notice, setNotice] = useState(() => noticeFor(search))
  const [error, setError] = useState<UiText | null>(null)
  const [calDavForm, setCalDavForm] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [recoveryAccountId, setRecoveryAccountId] = useState<string | null>(null)
  const recoveryAccount =
    state.status === 'ready'
      ? state.data.data.find((connection) => connection.id === recoveryAccountId)
      : undefined
  const googleRecovery = recoveryAccount?.provider === 'google' ? recoveryAccount : undefined
  const microsoftRecovery = recoveryAccount?.provider === 'microsoft' ? recoveryAccount : undefined
  const mounted = useMounted()
  const accountsHeading = useRef<HTMLHeadingElement>(null)
  const connectionRequest = useRef<AbortController | null>(null)
  const location = useLocation()
  const currentLocation = useRef(location)
  currentLocation.current = location

  useEffect(() => {
    const cancel = () => connectionRequest.current?.abort()
    const clicked = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (anchor instanceof HTMLAnchorElement && leavesPage(event, anchor, currentLocation.current))
        cancel()
    }
    // A suspended lazy route can keep this page mounted after navigation starts. Cancel
    // at the user's navigation intent, rather than waiting for React's eventual unmount.
    document.addEventListener('click', clicked, true)
    window.addEventListener('popstate', cancel)
    window.addEventListener('beforeunload', cancel)
    return () => {
      cancel()
      document.removeEventListener('click', clicked, true)
      window.removeEventListener('popstate', cancel)
      window.removeEventListener('beforeunload', cancel)
    }
  }, [])

  useEffect(() => {
    if (search.has('connection')) setSearch({}, { replace: true })
  }, [search, setSearch])

  async function connect(
    access: 'list' | 'sync' = 'sync',
    provider: 'google' | 'microsoft' = 'google',
  ) {
    connectionRequest.current?.abort()
    const request = new AbortController()
    connectionRequest.current = request
    const startedAt = window.location.pathname + window.location.search
    setPending(provider === 'google' ? 'connect' : 'connect-microsoft')
    setError(null)
    try {
      const { authorizationUrl } = await unwrap(
        provider === 'google'
          ? api.POST('/api/v1/calendar-connections/google/authorize', {
              body: { access },
              signal: request.signal,
            })
          : api.POST('/api/v1/calendar-connections/microsoft/authorize', {
              body: {},
              signal: request.signal,
            }),
      )
      if (
        !mounted.current ||
        request.signal.aborted ||
        window.location.pathname + window.location.search !== startedAt
      )
        return
      const target = new URL(authorizationUrl)
      const valid =
        provider === 'google'
          ? target.origin === 'https://accounts.google.com' &&
            target.pathname === '/o/oauth2/v2/auth'
          : target.origin === 'https://login.microsoftonline.com' &&
            target.pathname === '/common/oauth2/v2.0/authorize'
      if (!valid || target.username || target.password || target.hash)
        throw new Error('Invalid authorization endpoint')
      goTo(target.href)
    } catch (err) {
      if (mounted.current && !request.signal.aborted)
        setError(
          msg('Could not connect {0} Calendar. {1}', {
            '0': provider === 'google' ? 'Google' : 'Microsoft',
            '1': errorMessage(err),
          }),
        )
    } finally {
      if (mounted.current) setPending(null)
    }
  }

  async function calendarAction(
    id: string,
    action: 'toggle' | 'sync' | 'destination',
    selected = false,
  ) {
    setPending(action === 'sync' ? `sync:${id}` : id)
    setError(null)
    try {
      if (action === 'toggle')
        await unwrap(
          api.PATCH('/api/v1/calendars/{id}', {
            params: { path: { id } },
            body: { checkConflicts: selected },
          }),
        )
      else if (action === 'sync')
        await unwrap(
          api.POST('/api/v1/calendars/{id}/sync', { params: { path: { id } }, body: {} }),
        )
      else
        await unwrap(
          api.PUT('/api/v1/calendar-destination', { body: { calendarId: selected ? null : id } }),
        )
      if (!mounted.current) return
      setNotice(
        action === 'sync'
          ? 'Busy times synchronized for this calendar.'
          : action === 'toggle'
            ? 'Conflict calendar selection saved.'
            : 'Booking calendar saved. New bookings use this destination; existing meetings keep theirs.',
      )
      reload()
    } catch (err) {
      if (mounted.current) {
        setError(errorMessage(err))
        reload()
      }
    } finally {
      if (mounted.current) setPending(null)
    }
  }

  async function update(connection: Connection, disconnect: boolean) {
    setPending(connection.id)
    setError(null)
    try {
      if (disconnect)
        await unwrap(
          api.DELETE('/api/v1/calendar-connections/{id}', {
            params: { path: { id: connection.id } },
          }),
        )
      else
        await unwrap(
          api.POST('/api/v1/calendar-connections/{id}/refresh', {
            params: { path: { id: connection.id } },
            body: {},
          }),
        )
      if (!mounted.current) return
      setNotice(
        disconnect
          ? msg(
              '{0} Calendar disconnected. Stored credentials and local calendar data were deleted.',
              { '0': providerName(connection) },
            )
          : 'Calendar list refreshed.',
      )
      if (disconnect) accountsHeading.current?.focus()
      reload()
    } catch (err) {
      if (mounted.current) {
        setError(errorMessage(err))
        reload()
      }
    } finally {
      if (mounted.current) setPending(null)
    }
  }

  return (
    <div className="page stack">
      <PageHeader
        title={t('Calendars')}
        lede={t(
          'Choose calendars whose busy times block bookings, and an owned calendar for new booking events. Existing meetings keep their original calendar when you change the destination.',
        )}
      />
      {notice && (
        <div className="alert alert-info">
          <p role="status">{ui(notice)}</p>
          <button type="button" className="button button-small" onClick={() => setNotice(null)}>
            {t('Dismiss')}
          </button>
        </div>
      )}
      {error && (
        <p className="alert alert-error" role="alert">
          {ui(error)}
        </p>
      )}
      {state.status === 'loading' && <PageSkeleton label="Loading calendars…" />}
      {state.status === 'error' && (
        <div className="alert alert-error">
          <p role="alert">{ui(state.message)}</p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          {state.data.data.length > 0 && state.data.profileUnavailable && (
            <div className="alert alert-info" id="calendar-profile-hint">
              <p>
                {t(
                  'Could not load your profile. Try again before choosing where new bookings are written.',
                )}
              </p>
              <button type="button" className="button button-small" onClick={reload}>
                {t('Try again')}
              </button>
            </div>
          )}
          {state.data.data.length > 0 &&
            !state.data.hasProfile &&
            !state.data.profileUnavailable && (
              <p className="alert alert-info" id="calendar-profile-hint">
                {t('Create a profile before choosing where new bookings are written.')}{' '}
                <Link to={`${PATHS.settings}#profile-heading`}>{t('Create profile')}</Link>
              </p>
            )}
          <section
            id="booking-calendar-options"
            tabIndex={-1}
            className="stack"
            aria-label={t('Connected accounts')}
          >
            <h2 ref={accountsHeading} tabIndex={-1}>
              {t('Connected accounts')}
            </h2>
            {state.data.data.length === 0 && (
              <EmptyState
                title={t('No calendar accounts connected yet.')}
                action={
                  <>
                    <Link className="button button-primary" to={PATHS.eventTypes}>
                      {t('Set up event types')}
                    </Link>
                    {(state.data.googleEnabled ||
                      state.data.microsoftEnabled ||
                      state.data.caldavEnabled) && (
                      <a
                        className="button"
                        href={
                          state.data.googleEnabled
                            ? '#calendar-connection-options'
                            : state.data.microsoftEnabled
                              ? '#microsoft-calendar-connection-options'
                              : '#caldav-calendar-connection-options'
                        }
                      >
                        {t('Review calendar connection options')}
                      </a>
                    )}
                  </>
                }
              >
                <p>
                  {t(
                    'Connecting a calendar is optional. Basic booking works without one. Set up an event type to start taking bookings.',
                  )}
                </p>
              </EmptyState>
            )}
            {state.data.data.map((connection) => {
              const reconnect = needsReconnect(connection)
              const syncPermission = needsSyncPermission(connection)
              const permissionReview = needsPermissionReview(connection)
              const microsoftWritePermission = needsMicrosoftWritePermission(connection)
              const authorizationRequired =
                reconnect || syncPermission || permissionReview || microsoftWritePermission
              const providerEnabled =
                connection.provider === 'caldav'
                  ? state.data.caldavEnabled
                  : connection.provider === 'google'
                    ? state.data.googleEnabled
                    : state.data.microsoftEnabled
              const syncCapable = connection.syncAuthorized
              const writeCapable =
                connection.provider === 'microsoft'
                  ? connection.writeAuthorized === true
                  : syncCapable
              const conflictCount = connection.calendars.filter(
                (calendar) => calendar.checkConflicts,
              ).length
              const destination = connection.calendars.find(
                (calendar) => calendar.id === state.data.destinationCalendarId,
              )
              const destinationAvailable =
                destination &&
                writeCapable &&
                !reconnect &&
                destination.available !== false &&
                providerEnabled &&
                writableCalendar(connection.provider, destination)
              return (
                <article className="panel stack calendar-account" key={connection.id}>
                  <header className="calendar-account-heading">
                    <div>
                      <h3>
                        {connection.accountEmail ? (
                          <span data-l10n-value="identifier">
                            <BreakableText>{connection.accountEmail}</BreakableText>
                          </span>
                        ) : (
                          t('{0} account', { '0': providerName(connection) })
                        )}
                      </h3>
                      <p>
                        <span data-l10n-value="brand">{providerName(connection)}</span>{' '}
                        {t('Calendar')}
                      </p>
                    </div>
                    <span
                      className={`badge ${reconnect || permissionReview || (connection.provider === 'caldav' && connection.lastError) ? 'badge-warning' : 'badge-success'}`}
                    >
                      {reconnect
                        ? t('Reconnect required')
                        : connection.provider === 'caldav' && connection.lastError
                          ? t('Needs attention')
                          : permissionReview
                            ? t('Permissions required')
                            : t('Connected')}
                    </span>
                  </header>
                  {reconnect && connection.provider !== 'caldav' && (
                    <div className="alert alert-error">
                      <p role="alert">
                        {t('Access has expired or been removed. Connect this')}{' '}
                        <span data-l10n-value="brand">{providerName(connection)}</span>{' '}
                        {t('account again to restore it.')}
                      </p>
                      <a
                        href={
                          connection.provider === 'microsoft'
                            ? '#microsoft-calendar-connection-options'
                            : '#calendar-connection-options'
                        }
                      >
                        {t('Review calendar connection options')}
                      </a>
                    </div>
                  )}
                  {!reconnect && permissionReview && (
                    <p className="alert alert-error" role="alert">
                      {t(
                        'Calendar permissions need attention. Busy-time synchronization is reported separately below.',
                      )}
                    </p>
                  )}
                  {authorizationRequired && connection.provider !== 'caldav' && (
                    <div className="stack">
                      {microsoftWritePermission && !reconnect && (
                        <p>
                          {t('Reconnect Microsoft Calendar to allow writing new booking events.')}
                        </p>
                      )}
                      <p>{ui(accountHint(connection))}</p>
                      {providerEnabled && (
                        <a
                          href={
                            connection.provider === 'google'
                              ? '#calendar-connection-options'
                              : '#microsoft-calendar-connection-options'
                          }
                          onClick={() => setRecoveryAccountId(connection.id)}
                        >
                          {ui(recoveryLabel(connection))}
                        </a>
                      )}
                    </div>
                  )}
                  {connection.lastError === 'provider_unavailable' &&
                    !(
                      connection.provider === 'microsoft' &&
                      connection.calendars.some(
                        (calendar) =>
                          calendar.checkConflicts && calendar.syncError === 'provider_unavailable',
                      )
                    ) && (
                      <p className="alert alert-error" role="alert">
                        {t(
                          'The calendar provider could not be reached. Try refreshing the calendar list again.',
                        )}
                      </p>
                    )}
                  <dl className="calendar-account-summary">
                    <div>
                      <dt>{t('Busy-time sync')}</dt>
                      <dd>{ui(syncSummary(connection, providerEnabled))}</dd>
                    </div>
                    <div>
                      <dt>{t('Conflict checks')}</dt>
                      <dd>
                        {syncCapable
                          ? t('{0} selected', { '0': conflictCount })
                          : t('Not available')}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('New bookings')}</dt>
                      <dd>
                        {destination ? (
                          <>
                            <span data-l10n-value="name">{destination.name}</span>
                            {(!destinationAvailable || permissionReview) && (
                              <span className="calendar-unavailable">
                                {!destinationAvailable
                                  ? t('Unavailable for new bookings')
                                  : t('Calendar permissions need review')}
                              </span>
                            )}
                          </>
                        ) : (
                          t('Not written to this account')
                        )}
                      </dd>
                    </div>
                  </dl>
                  {destination && (!destinationAvailable || permissionReview) && (
                    <a href="#booking-calendar-options">{t('Choose another booking calendar')}</a>
                  )}
                  {connection.provider === 'google' && !connection.syncAuthorized && (
                    <div className="stack">
                      <p>
                        {t(
                          'This connection has calendar-list access only. Enable synchronization to use busy times and write booking events.',
                        )}
                      </p>
                      <a href="#calendar-connection-options">
                        {t('Review synchronization permissions')}
                      </a>
                    </div>
                  )}
                  <ul
                    className="row-list calendar-list"
                    // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
                    role="list"
                  >
                    {connection.calendars.map((calendar) => (
                      <li className="row calendar-item" key={calendar.id}>
                        <div className="row-body">
                          <div className="row-title">
                            <h4 id={`calendar-${calendar.id}`} className="row-name user-content">
                              <span data-l10n-value="name">{calendar.name}</span>
                              {calendar.isPrimary ? t(' (primary)') : ''}
                            </h4>
                          </div>
                          <dl className="row-meta row-meta-wrap calendar-purpose">
                            <div className="row-long">
                              <dt className="visually-hidden">{t('Conflict checks')}</dt>
                              <dd>
                                {calendar.checkConflicts
                                  ? t('Selected for conflict checks')
                                  : t('Not used for conflict checks')}
                              </dd>
                            </div>
                            <div className="row-long">
                              <dt className="visually-hidden">{t('New bookings')}</dt>
                              <dd>
                                {state.data.destinationCalendarId === calendar.id
                                  ? destinationAvailable
                                    ? permissionReview
                                      ? t('Selected for new bookings — review permissions')
                                      : t('Selected for new bookings')
                                    : t('Selected for new bookings — unavailable')
                                  : t('Not a booking destination')}
                              </dd>
                            </div>
                          </dl>
                        </div>
                        <div className="row-more">
                          {calendar.writebackStatus && calendar.writebackStatus !== 'succeeded' && (
                            <p
                              className={
                                calendar.writebackStatus === 'failed'
                                  ? 'alert alert-error'
                                  : undefined
                              }
                            >
                              {t(
                                calendar.writebackStatus === 'failed'
                                  ? 'A booking copy needs attention.'
                                  : calendar.writebackStatus === 'retrying'
                                    ? 'Hourmere will retry syncing a booking copy.'
                                    : 'A booking copy has a pending change.',
                              )}{' '}
                              {calendar.writebackError &&
                                Object.hasOwn(writebackMessages, calendar.writebackError) &&
                                t(writebackMessages[calendar.writebackError])}
                            </p>
                          )}
                          {connection.provider === 'google' &&
                            calendar.accessRole === 'owner' &&
                            state.data.destinationCalendarId === calendar.id &&
                            calendar.timeZone &&
                            state.data.defaultScheduleZone &&
                            zoneName(calendar.timeZone) !==
                              zoneName(state.data.defaultScheduleZone) && (
                              <p className="alert alert-info">
                                {t(
                                  'This Google calendar uses {calendarZone}; your availability uses {scheduleZone}. Bookings land at the same moment; Google Calendar usually shows them in {calendarZone} time.',
                                  {
                                    calendarZone: zoneName(calendar.timeZone),
                                    scheduleZone: zoneName(state.data.defaultScheduleZone),
                                  },
                                )}{' '}
                                <Link to={PATHS.availability}>
                                  {t('Review availability time zone')}
                                </Link>
                              </p>
                            )}
                          <div
                            aria-live="polite"
                            aria-atomic="true"
                            role={pending === `sync:${calendar.id}` ? 'status' : undefined}
                          >
                            {pending === `sync:${calendar.id}`
                              ? t('Synchronizing busy times…')
                              : null}
                          </div>
                          {(connection.syncAuthorized ||
                            calendar.checkConflicts ||
                            state.data.destinationCalendarId === calendar.id) && (
                            <fieldset
                              className="form-fieldset calendar-controls"
                              aria-labelledby={`calendar-${calendar.id}`}
                              aria-busy={pending === `sync:${calendar.id}` || undefined}
                              disabled={pending !== null}
                            >
                              <label className="checkbox">
                                <input
                                  type="checkbox"
                                  checked={calendar.checkConflicts}
                                  disabled={
                                    pending !== null ||
                                    (!calendar.checkConflicts &&
                                      (calendar.accessRole === 'freeBusyReader' ||
                                        calendar.available === false ||
                                        connection.status !== 'active' ||
                                        (connection.provider === 'microsoft' && reconnect) ||
                                        !providerEnabled ||
                                        !connection.syncAuthorized))
                                  }
                                  onChange={(event) =>
                                    calendarAction(calendar.id, 'toggle', event.target.checked)
                                  }
                                />
                                {t('Check this calendar for conflicts')}
                              </label>
                              {calendar.syncError === 'calendar_removed' ? (
                                <p>
                                  {t(
                                    removedCalendarMessage(
                                      connection.provider,
                                      calendar.checkConflicts,
                                    ),
                                  )}
                                </p>
                              ) : (
                                calendar.checkConflicts && (
                                  <>
                                    <p>
                                      {connection.provider === 'microsoft' &&
                                      !reconnect &&
                                      calendar.syncError === 'permissions_missing'
                                        ? t(
                                            'Microsoft denied access to this calendar. Booking times stay unavailable until access is restored.',
                                          )
                                        : calendar.syncError || calendar.available === false
                                          ? t(
                                              'Synchronization failed. Booking times stay unavailable until synchronization recovers.',
                                            )
                                          : calendar.lastSyncedAt
                                            ? t('Last synchronized: {0}', {
                                                '0': syncTimestamp.format(
                                                  new Date(calendar.lastSyncedAt),
                                                ),
                                              })
                                            : t(
                                                'Synchronization is not ready yet. Booking times stay unavailable until it completes.',
                                              )}
                                    </p>
                                    <button
                                      type="button"
                                      className="button button-small"
                                      disabled={
                                        connection.status !== 'active' ||
                                        calendar.available === false ||
                                        !providerEnabled ||
                                        !connection.syncAuthorized ||
                                        reconnect ||
                                        (connection.lastError === 'permissions_missing' &&
                                          calendar.syncError === 'permissions_missing')
                                      }
                                      onClick={() => calendarAction(calendar.id, 'sync')}
                                    >
                                      {calendar.syncError || calendar.available === false
                                        ? t('Retry synchronization')
                                        : t('Sync now')}
                                    </button>
                                  </>
                                )
                              )}
                              {(state.data.destinationCalendarId === calendar.id ||
                                (writableCalendar(connection.provider, calendar) &&
                                  (connection.provider !== 'microsoft' || writeCapable))) && (
                                <button
                                  type="button"
                                  className="button button-small"
                                  aria-describedby={
                                    state.data.hasProfile ||
                                    state.data.destinationCalendarId === calendar.id
                                      ? undefined
                                      : 'calendar-profile-hint'
                                  }
                                  disabled={
                                    state.data.destinationCalendarId !== calendar.id &&
                                    (!state.data.hasProfile ||
                                      calendar.available === false ||
                                      connection.status !== 'active' ||
                                      !providerEnabled ||
                                      !writeCapable ||
                                      (connection.provider === 'microsoft' && reconnect))
                                  }
                                  onClick={() =>
                                    calendarAction(
                                      calendar.id,
                                      'destination',
                                      state.data.destinationCalendarId === calendar.id,
                                    )
                                  }
                                >
                                  {state.data.destinationCalendarId === calendar.id
                                    ? t('Stop writing bookings here')
                                    : t('Write new bookings here')}
                                </button>
                              )}
                            </fieldset>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                  {!connection.calendars.length && (
                    <p>{t('No calendars found in this account.')}</p>
                  )}
                  <fieldset className="form-fieldset" disabled={pending !== null}>
                    <div className="form-actions">
                      {connection.provider === 'caldav' && (
                        <button
                          type="button"
                          className="button"
                          disabled={!providerEnabled}
                          onClick={() => setCalDavForm(connection.id)}
                        >
                          {t('Reconnect CalDAV')}
                        </button>
                      )}
                      {connection.provider !== 'caldav' &&
                        (connection.provider === 'google'
                          ? state.data.googleEnabled
                          : state.data.microsoftEnabled) && (
                          <button
                            type="button"
                            className="button"
                            disabled={pending !== null || connection.status !== 'active'}
                            onClick={() => update(connection, false)}
                          >
                            {t('Refresh calendar list')}
                          </button>
                        )}
                      <ConfirmAction
                        label={t('Disconnect')}
                        className="button-quiet-danger"
                        accessibleLabel={t('Disconnect {0}', {
                          '0': connection.accountEmail ?? `${providerName(connection)} account`,
                        })}
                        prompt={
                          connection.provider === 'caldav'
                            ? t(
                                'Disconnect stops synchronization and booking updates, deletes stored credentials and local calendar data, and leaves existing events on the server. Revoke the app password with your provider separately.',
                              )
                            : t(
                                'Disconnect {0}? This deletes stored credentials and local calendar data. You can also remove Hourmere’s access in {1} account settings.',
                                {
                                  '0':
                                    connection.accountEmail ??
                                    `this ${providerName(connection)} account`,
                                  '1': providerName(connection),
                                },
                              )
                        }
                        confirmLabel={t('Disconnect account')}
                        busyLabel={t('Disconnecting…')}
                        failure={t('Could not disconnect {0} Calendar.', {
                          '0': providerName(connection),
                        })}
                        onConfirm={() => update(connection, true)}
                      />
                    </div>
                  </fieldset>
                </article>
              )
            })}
          </section>
          <h2>{t('Calendar connection options')}</h2>
          {state.data.caldavEnabled && (
            <section
              id="caldav-calendar-connection-options"
              className="stack"
              aria-label={t('Connect CalDAV')}
            >
              {calDavForm === null ? (
                <button type="button" className="button" onClick={() => setCalDavForm('')}>
                  {t('Connect CalDAV')}
                </button>
              ) : (
                <CalDavConnect
                  key={calDavForm}
                  connectionId={calDavForm || undefined}
                  profileState={
                    state.data.profileUnavailable
                      ? 'unknown'
                      : state.data.hasProfile
                        ? 'ready'
                        : 'missing'
                  }
                  onClose={() => setCalDavForm(null)}
                  onSaved={() => {
                    setCalDavForm(null)
                    setNotice('CalDAV connection saved. Selected calendars are synchronizing.')
                    reload()
                  }}
                />
              )}
            </section>
          )}
          {state.data.googleEnabled ? (
            <section
              id="calendar-connection-options"
              tabIndex={-1}
              className="stack"
              aria-label={t('Connect Google Calendar')}
            >
              <div id="google-calendar-permissions" className="stack">
                <p>
                  {t(
                    'Google will ask for your email, calendar list and event access: to check busy times on selected calendars, and to create one private copy of each new booking on the calendar you own and select. Changing this destination affects new bookings; existing booking copies continue to be updated or cancelled on their original calendar. Automatic Google Meet adds a link only when you enable it. Busy-time synchronization stores times and event IDs, not event titles or descriptions. Connecting is optional and separate from signing in.',
                  )}
                </p>
                <p>
                  {text(
                    'Disconnect deletes stored credentials and local calendar data, but leaves existing event copies in Google Calendar and does not revoke your Google grant. You can revoke access in your Google Account:',
                  )}{' '}
                  <a
                    href="https://myaccount.google.com/connections"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('Google Account connections')}
                  </a>
                  {t('.')}
                </p>
                {instance.status === 'ready' && instance.data.privacyPolicyUrl && (
                  <p>
                    <a
                      href={instance.data.privacyPolicyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('Privacy policy')}
                    </a>
                  </p>
                )}
                {instance.status === 'error' && (
                  <div className="alert alert-error">
                    <p role="alert">
                      {t(
                        'Could not load privacy information. Try again before connecting Google Calendar.',
                      )}
                    </p>
                    <button type="button" className="button" onClick={reloadInstance}>
                      {t('Try again')}
                    </button>
                  </div>
                )}
              </div>
              <div className="form-actions">
                {googleRecovery && <p>{ui(accountHint(googleRecovery))}</p>}
                <button
                  type="button"
                  className="button button-primary"
                  aria-describedby="google-calendar-permissions"
                  disabled={pending !== null || instance.status !== 'ready'}
                  onClick={() => connect()}
                >
                  {pending === 'connect'
                    ? t('Opening Google…')
                    : googleRecovery
                      ? ui(recoveryLabel(googleRecovery))
                      : t('Connect Google Calendar')}
                </button>
                {!googleRecovery &&
                  state.data.data.some(
                    (connection) => connection.provider === 'google' && !connection.syncAuthorized,
                  ) && (
                    <button
                      type="button"
                      className="button"
                      aria-describedby="google-calendar-permissions"
                      disabled={pending !== null || instance.status !== 'ready'}
                      onClick={() => connect('sync')}
                    >
                      {t('Enable calendar synchronization')}
                    </button>
                  )}
              </div>
            </section>
          ) : (
            <p id="calendar-connection-options" tabIndex={-1} className="alert alert-info">
              {t('You can’t connect Google Calendar here right now.')}
              <SetupGuideLink page="google-calendar#configure-the-provider" />
            </p>
          )}
          {state.data.microsoftEnabled ? (
            <section
              id="microsoft-calendar-connection-options"
              tabIndex={-1}
              className="stack"
              aria-label={t('Connect Microsoft Calendar')}
            >
              <p id="microsoft-calendar-permissions">
                {t(
                  'Microsoft will ask for your account identity, continuing access and permission to read and write calendar events. Hourmere checks busy times on the calendars you select, creates private copies on your chosen booking calendar and updates or removes those copies when bookings change. Connecting is separate from signing in.',
                )}
              </p>
              {microsoftRecovery && <p>{ui(accountHint(microsoftRecovery))}</p>}
              <div>
                <button
                  type="button"
                  className="button button-primary"
                  aria-describedby="microsoft-calendar-permissions"
                  disabled={pending !== null}
                  onClick={() => connect('list', 'microsoft')}
                >
                  {pending === 'connect-microsoft'
                    ? t('Opening Microsoft…')
                    : microsoftRecovery
                      ? ui(recoveryLabel(microsoftRecovery))
                      : t('Connect Microsoft Calendar')}
                </button>
              </div>
            </section>
          ) : (
            <p
              id="microsoft-calendar-connection-options"
              tabIndex={-1}
              className="alert alert-info"
            >
              {t('You can’t connect Microsoft Calendar here right now.')}
              <SetupGuideLink page="microsoft-calendar#register-the-application" />
            </p>
          )}
        </>
      )}
    </div>
  )
}

import { useAdminTimePreferences } from '../admin-time-preferences.ts'
import { dateTimeFormatter } from '../time-preferences.ts'
