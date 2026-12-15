import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { ConfirmationDialog } from '../components/ConfirmationDialog.tsx'
import { UserContentLines } from '../components/UserContent.tsx'
import { useMounted, usePageTitle } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import type { UiText } from '../i18n/translate.ts'
import {
  type CancelSeries,
  cancelManagedSeries,
  cancelManagedSeriesMember,
  codeOf,
  failureMessage,
  getManagedSeries,
  getManagedSeriesMember,
  type ManagedBooking,
  type ManagedSeries,
  NetworkError,
  PublicRequestError,
  randomKey,
  rescheduleManagedSeriesMember,
  rescheduleSlots,
  type SeriesCancellation,
  type Slot,
} from './api.ts'
import { bookingLocationUrl, LocationDetails, When } from './BookingDetails.tsx'
import { now, preferredLocale } from './env.ts'
import { FocusHeading, PublicLayout, PublicStatus } from './PublicLayout.tsx'
import { useRequest } from './paths.ts'
import { SlotPicker } from './SlotPicker.tsx'
import './series-manage.css'
import { formatDate, formatTime } from './time.ts'
import {
  useVisitorTimePreferences,
  VisitorTimePreferencesProvider,
} from './VisitorTimePreferences.tsx'

type Occurrence = ManagedSeries['occurrences'][number]

function seriesToken(hash: string) {
  return /^#[A-Za-z0-9_-]{43}$/.test(hash) ? hash.slice(1) : null
}

export function SeriesManagePage() {
  const { t } = useI18n()
  const location = useLocation()
  const navigate = useNavigate()
  const [link, setLink] = useState(() => ({ token: seriesToken(location.hash), visit: 0 }))
  const read = useRef<string | null>(location.hash)
  usePageTitle('seriesManage.title')

  // Follow the occurrence manage page's replace navigation, including a fresh link
  // opened into this tab. Keep the capability only in the current visit's memory.
  useEffect(() => {
    if (!location.hash) {
      read.current = null
      return
    }
    if (location.hash !== read.current) {
      read.current = location.hash
      setLink((current) => ({ token: seriesToken(location.hash), visit: current.visit + 1 }))
    }
    navigate({ pathname: location.pathname, search: location.search }, { replace: true })
  }, [location.hash, location.pathname, location.search, navigate])

  if (!link.token)
    return (
      <PublicLayout>
        <div className="card public-card">
          <h1>{t('seriesManage.openLink')}</h1>
          <p>{t('seriesManage.linkHelp')}</p>
        </div>
      </PublicLayout>
    )

  return (
    <VisitorTimePreferencesProvider>
      <ManageSeries key={link.visit} token={link.token} />
    </VisitorTimePreferencesProvider>
  )
}

function upcoming(member: Occurrence, at: number) {
  return member.status === 'confirmed' && Date.parse(member.start) > at
}

type MemberAction = {
  kind: 'move' | 'cancel'
  member: Occurrence
  requestId?: string | undefined
}

type Action = MemberAction | { kind: 'series'; fromOrdinal?: number | undefined; key: string }

type Feedback = { kind: 'error' | 'status'; message: UiText }

function ManageSeries({ token }: { token: string }) {
  const { t, ui, formatLocale } = useI18n()
  const mounted = useMounted()
  const focus = useRef<HTMLElement | null>(null)
  const [action, setAction] = useState<Action | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [receipt, setReceipt] = useState<SeriesCancellation | null>(null)
  // Reuse unchanged members after our own write only if the revision confirms
  // that no other changes intervened. This avoids spending the manage rate limit
  // rereading every member after successive actions.
  const detailsCache = useRef<{ revision: string; details: Map<string, ManagedBooking> } | null>(
    null,
  )
  const load = useCallback(
    async (signal: AbortSignal) => {
      const series = await getManagedSeries(token, signal)
      const cached =
        detailsCache.current?.revision === series.revision
          ? detailsCache.current.details
          : undefined
      const details = new Map<string, ManagedBooking>()
      if (series.access === 'booker') {
        const at = now()
        await Promise.all(
          series.occurrences
            .filter((member) => upcoming(member, at))
            .map(async (member) => {
              try {
                const booking =
                  cached?.get(member.bookingId) ??
                  (await getManagedSeriesMember(token, member.ordinal, signal))
                // The ordinal may have moved or been cancelled since the list read.
                if (booking.id === member.bookingId && booking.status === member.status)
                  details.set(member.bookingId, booking)
              } catch {
                // Keep the list and permitted meeting links visible if a member read fails.
              }
            }),
        )
      }
      return { series, details }
    },
    [token],
  )
  const [state, reload] = useRequest(load)
  const browserLocale = useMemo(preferredLocale, [])
  const locale = formatLocale ?? browserLocale

  function refresh() {
    detailsCache.current = null
    reload()
  }

  function open(next: Action, trigger: HTMLElement) {
    focus.current = trigger
    setFeedback(null)
    setAction(next)
  }

  function back() {
    setAction(null)
  }

  useLayoutEffect(() => {
    if (action === null) {
      focus.current?.focus()
      focus.current = null
    }
  }, [action])

  if (state.status !== 'ready') {
    return (
      <PublicLayout>
        {state.status === 'loading' ? (
          <PublicStatus>{t('seriesManage.loading')}</PublicStatus>
        ) : (
          <div className="card public-card">
            <FocusHeading>
              {codeOf(state.error) === 'series_not_found'
                ? t('This link doesn’t work')
                : t('seriesManage.loadError')}
            </FocusHeading>
            {feedback && <p role="status">{ui(feedback.message)}</p>}
            <p role="alert">
              {codeOf(state.error) === 'series_not_found'
                ? t('seriesManage.linkHelp')
                : ui(failureMessage(state.error))}
            </p>
            {codeOf(state.error) !== 'series_not_found' && (
              <button type="button" className="button" onClick={refresh}>
                {t('Try again')}
              </button>
            )}
          </div>
        )}
      </PublicLayout>
    )
  }

  const { series, details } = state.data
  const at = now()
  const booker = series.access === 'booker'
  const lastUpcoming = series.occurrences.findLast((member) => upcoming(member, at))?.ordinal ?? 0

  async function submit(slot?: Slot, key?: string) {
    if (!booker || !action || busy || (action.kind === 'move' && (!slot || !key))) return
    setBusy(true)
    setFeedback(null)
    let message: UiText | undefined
    const nextDetails = new Map(details)
    try {
      if (action.kind === 'series') {
        const expectedRevision = series.revision
        const body: CancelSeries =
          action.fromOrdinal === undefined
            ? { scope: 'all', expectedRevision }
            : { scope: 'following', fromOrdinal: action.fromOrdinal, expectedRevision }
        const result = await cancelManagedSeries(token, body, action.key)
        if (!mounted.current) return
        setReceipt(result)
      } else {
        const body = {
          ordinal: action.member.ordinal,
          expectedRevision: series.revision,
          ...(action.requestId && { rescheduleRequestId: action.requestId }),
        }
        if (slot && key) {
          await rescheduleManagedSeriesMember(token, { ...body, start: slot.start }, key)
          message = 'Your booking is moved to the new time.'
        } else {
          await cancelManagedSeriesMember(token, body)
          message = 'Your booking is cancelled.'
        }
        if (!mounted.current) return
        nextDetails.delete(action.member.bookingId)
      }
      detailsCache.current = {
        revision: String(BigInt(series.revision) + 1n),
        details: nextDetails,
      }
      setAction(null)
      setFeedback(message ? { kind: 'status', message } : null)
      reload()
    } catch (error) {
      if (!mounted.current) return
      const code = codeOf(error)
      if (code === 'series_changed' || code === 'reschedule_request_changed') {
        setAction(null)
        setFeedback({
          kind: 'error',
          message:
            code === 'series_changed' ? 'seriesManage.changed' : 'seriesManage.requestChanged',
        })
        refresh()
      } else {
        const uncertain =
          error instanceof NetworkError ||
          (error instanceof PublicRequestError && error.status >= 500)
        const slotChanged = code === 'slot_taken' || code === 'slot_unavailable'
        setFeedback({
          kind: 'error',
          message: slotChanged
            ? 'That time is no longer available. Please pick another one.'
            : uncertain
              ? 'seriesManage.mutationError'
              : failureMessage(error),
        })
        if (slotChanged) return true
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const notices = (
    <>
      {feedback && action?.kind !== 'move' && (
        <p className="notice" role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {ui(feedback.message)}
        </p>
      )}
      {receipt && (
        <div className="notice" role="status">
          <p>{t('seriesManage.cancelSummary')}</p>
          <p>{t('seriesManage.cancelledCount', { count: receipt.affected.length })}</p>
          <p>{t('seriesManage.unchangedCount', { count: receipt.unchanged.length })}</p>
        </div>
      )}
    </>
  )

  return (
    <PublicLayout wide={action?.kind === 'move'} timeDisplay>
      <div className="series-manage stack">
        <div className="card public-card">
          <FocusHeading preserveFocus>{t('seriesManage.title')}</FocusHeading>
          {!booker && <p>{t('seriesManage.readOnly')}</p>}
          <div className="form-actions">
            <button type="button" className="button" disabled={action !== null} onClick={refresh}>
              {t('seriesManage.refresh')}
            </button>
            {booker && lastUpcoming > 0 && (
              <button
                type="button"
                className="button button-danger"
                disabled={action !== null}
                onClick={(event) => open({ kind: 'series', key: randomKey() }, event.currentTarget)}
              >
                {t('seriesManage.cancelAll')}
              </button>
            )}
          </div>
          {notices}
        </div>
        {action && action.kind !== 'move' && (busy || feedback) && (
          <div className="card public-card">
            {busy ? (
              <PublicStatus>{t('Cancelling…')}</PublicStatus>
            ) : (
              <div className="form-actions">
                <button type="button" className="button" onClick={back}>
                  {t('seriesManage.back')}
                </button>
                <button
                  type="button"
                  className="button button-danger"
                  onClick={() => {
                    setFeedback(null)
                  }}
                >
                  {t('Try again')}
                </button>
              </div>
            )}
          </div>
        )}
        {booker && action?.kind === 'move' && (
          <SeriesMove
            action={action}
            token={token}
            timeZone={series.timeZone}
            locale={locale}
            busy={busy}
            onBack={back}
            onSubmit={submit}
            feedback={feedback}
          />
        )}
        {series.occurrences.map((member) => (
          <SeriesMember
            key={member.id}
            member={member}
            count={series.count}
            timeZone={series.timeZone}
            locale={locale}
            booker={booker}
            booking={details.get(member.bookingId)}
            at={at}
            lastUpcoming={lastUpcoming}
            disabled={action !== null}
            onOpen={open}
          />
        ))}
        {booker && action?.kind === 'cancel' && !busy && !feedback && (
          <ConfirmationDialog
            heading={t('Cancel this booking?')}
            description={t('seriesManage.cancelOneDescription', { ordinal: action.member.ordinal })}
            confirmLabel={t('Cancel booking')}
            destructive
            onCancel={back}
            onConfirm={() => void submit()}
          />
        )}
        {booker && action?.kind === 'series' && !busy && !feedback && (
          <ConfirmationDialog
            heading={t(
              action.fromOrdinal === undefined
                ? 'seriesManage.cancelAll'
                : 'seriesManage.cancelFollowing',
            )}
            description={
              action.fromOrdinal === undefined
                ? t('seriesManage.cancelAllDescription')
                : t('seriesManage.cancelFollowingDescription', { ordinal: action.fromOrdinal })
            }
            confirmLabel={t('seriesManage.confirmCancel')}
            destructive
            onCancel={back}
            onConfirm={() => void submit()}
          />
        )}
      </div>
    </PublicLayout>
  )
}

function SeriesMember({
  member,
  count,
  timeZone,
  locale,
  booker,
  booking,
  at,
  lastUpcoming,
  disabled,
  onOpen,
}: {
  member: Occurrence
  count: number
  timeZone: string
  locale: string
  booker: boolean
  booking: ManagedBooking | undefined
  at: number
  lastUpcoming: number
  disabled: boolean
  onOpen: (action: Action, trigger: HTMLElement) => void
}) {
  const { t } = useI18n()
  const { clock } = useVisitorTimePreferences()
  const id = useId()
  const active = upcoming(member, at)
  const request = booking?.pendingReschedule
  const openRequest = request && Date.parse(request.expiresAt) > at ? request : undefined
  const deadline = openRequest ? Date.parse(openRequest.expiresAt) : 0
  const deadlineOpen = (value: string | null) => value === null || Date.parse(value) > at
  return (
    <article className="card public-card" aria-labelledby={id}>
      <h2 id={id}>{t('seriesManage.occurrence', { ordinal: member.ordinal, count })}</h2>
      {booker && (
        <p>
          <bdi>{member.title}</bdi>
        </p>
      )}
      <p>
        <When start={member.start} end={member.end} timeZone={timeZone} locale={locale} />
      </p>
      <p>{t(member.status === 'cancelled' ? 'seriesManage.cancelled' : 'Confirmed')}</p>
      {member.updatedSeparately && <p>{t('seriesManage.updatedSeparately')}</p>}
      {member.status === 'confirmed' && <SeriesMeeting member={member} />}
      {booker && openRequest && (
        <div className="notice">
          <p>
            {t('seriesManage.requestPending', {
              deadline: `${formatDate(deadline, timeZone, locale)} ${formatTime(deadline, timeZone, locale, { clock })}`,
            })}
          </p>
          {openRequest.note && <UserContentLines text={openRequest.note} />}
        </div>
      )}
      {booker && active && !booking && <p role="status">{t('seriesManage.memberUnavailable')}</p>}
      {booker && (active || member.ordinal <= lastUpcoming) && (
        <div className="form-actions">
          {active && booking && deadlineOpen(booking.changeDeadlines.rescheduleBy) && (
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={(event) =>
                onOpen({ kind: 'move', member, requestId: openRequest?.id }, event.currentTarget)
              }
            >
              {t('Reschedule')}
            </button>
          )}
          {active && booking && deadlineOpen(booking.changeDeadlines.cancelBy) && (
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={(event) =>
                onOpen({ kind: 'cancel', member, requestId: openRequest?.id }, event.currentTarget)
              }
            >
              {t('seriesManage.cancelOne')}
            </button>
          )}
          {member.ordinal <= lastUpcoming && (
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={(event) =>
                onOpen(
                  { kind: 'series', fromOrdinal: member.ordinal, key: randomKey() },
                  event.currentTarget,
                )
              }
            >
              {t('seriesManage.cancelFollowing')}
            </button>
          )}
        </div>
      )}
    </article>
  )
}

function SeriesMeeting({ member }: { member: Occurrence }) {
  const { t } = useI18n()
  const { linkState, location } = member
  if (linkState === 'pending') return <p>{t('seriesManage.linkPending')}</p>
  if (linkState === 'failed') return <p>{t('seriesManage.noAutomaticLink')}</p>
  const url = location && bookingLocationUrl(location)
  if (url)
    return (
      <p>
        <a href={url} target="_blank" rel="noopener noreferrer">
          {t('seriesManage.join')}
        </a>
      </p>
    )
  return (
    <div>
      {location && <LocationDetails location={location} />}
      {(!location ||
        ['microsoft_teams', 'google_meet', 'zoom', 'link'].includes(location.kind)) && (
        <p>{t('seriesManage.linkUnknown')}</p>
      )}
    </div>
  )
}

function SeriesMove({
  action,
  token,
  timeZone: initialZone,
  locale,
  busy,
  onBack,
  onSubmit,
  feedback,
}: {
  action: MemberAction
  token: string
  timeZone: string
  locale: string
  busy: boolean
  onBack: () => void
  onSubmit: (slot: Slot, key: string) => Promise<boolean | undefined>
  feedback: Feedback | null
}) {
  const { t } = useI18n()
  const { member } = action
  const [start] = useState(now)
  const [timeZone, setTimeZone] = useState(initialZone)
  const [selected, setSelected] = useState<{ slot: Slot; key: string }>()
  const [slotVersion, setSlotVersion] = useState(0)
  const load = useMemo(() => rescheduleSlots(token, member.ordinal), [token, member.ordinal])

  async function confirm() {
    if (selected && (await onSubmit(selected.slot, selected.key))) {
      setSelected(undefined)
      setSlotVersion((version) => version + 1)
    }
  }

  return (
    <div className="card public-card">
      <button type="button" className="button" disabled={busy} onClick={onBack}>
        {t('seriesManage.back')}
      </button>
      <SlotPicker
        load={load}
        durationMinutes={Math.round((Date.parse(member.end) - Date.parse(member.start)) / 60_000)}
        timeZone={timeZone}
        onTimeZoneChange={setTimeZone}
        locale={locale}
        now={start}
        selected={selected?.slot ?? null}
        excludeStart={member.start}
        onSelect={(slot) => {
          if (!busy)
            setSelected((current) =>
              current?.slot.start === slot.start ? current : { slot, key: randomKey() },
            )
        }}
        version={slotVersion}
        title={t('Pick a new time')}
        focusTitle
        notice={feedback?.message}
      />
      {selected && (
        <div className="stack">
          <p>
            <When
              start={selected.slot.start}
              end={selected.slot.end}
              timeZone={timeZone}
              locale={locale}
            />
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {t(busy ? 'Moving…' : 'Confirm new time')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
