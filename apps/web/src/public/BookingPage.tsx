import { interfaceLanguage } from '@hourmere/core/language'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router'
import { ConferenceNotice } from '../components/ConferenceNotice.tsx'
import { EmailDeliveryHint } from '../components/EmailDeliveryHint.tsx'
import { UserContentList, UserContentMessage } from '../components/UserContent.tsx'
import { usePageTitle } from '../hooks.ts'
import { formatDuration } from '../i18n/duration.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { literal, msg, type UiText } from '../i18n/translate.ts'
import { AddToCalendar, ManageLink } from './AddToCalendar.tsx'
import {
  type BookingSeriesCreation,
  type CreateBooking,
  type CreateBookingSeries,
  codeOf,
  createBooking,
  createBookingSeries,
  createOneTimeLinkBooking,
  eventSlots,
  failureMessage,
  getEventType,
  getOneTimeBookingPage,
  type OneTimeBookingPage as OneTimeBookingPageData,
  oneTimeLinkSlots,
  type PublicBookingResult,
  type PublicEventType,
  PublicRequestError,
  randomKey,
  type Slot,
  type SlotLoader,
  startPublicCheckout,
} from './api.ts'
import {
  BookingPerson,
  DetailList,
  LocationDetails,
  locationText,
  When,
} from './BookingDetails.tsx'
import { BookingForm, type BookingFormValues, selectedLocation } from './BookingForm.tsx'
import {
  BookingDetailsStep,
  BookingEventInfo,
  BookingOptions,
  BookingSelectedTime,
  bookingHostTimeZone,
} from './BookingPageParts.tsx'
import {
  BookingSeriesConfirmation,
  BookingSeriesOptions,
  BookingSeriesPreviewPanel,
  type SeriesSelection,
  seriesPreviewInput,
  unknownSeriesAvailability,
  useSeriesPreview,
} from './BookingSeries.tsx'
import { monthOf } from './calendar.ts'
import { CHECKOUT_RETURN_PATH, rememberCheckout } from './checkout-return.ts'
import {
  embedParentRedirectAllowed,
  notifyEmbedBooked,
  notifyEmbedReady,
  useBookingFrame,
  useEmbedded,
} from './embed-context.ts'
import { now as currentTime, detectTimeZone, preferredLocale } from './env.ts'
import {
  CreateBookingLink,
  FocusHeading,
  HostAvatar,
  PublicLayout,
  PublicNotFound,
  PublicStatus,
} from './PublicLayout.tsx'
import {
  normalizedHandle,
  normalizedSlug,
  type RequestState,
  teamSlug,
  useRequest,
} from './paths.ts'
import { SlotPicker, type SlotPickerPosition } from './SlotPicker.tsx'
import { parseSlotLink, type SlotIntent } from './slot-link.ts'
import { dateKeyIn, zoneName } from './time.ts'
import { VisitorTimePreferencesProvider } from './VisitorTimePreferences.tsx'
import {
  bookingErrors,
  bookingLocale,
  type FieldErrors,
  guestsFor,
  responsesFor,
} from './validation.ts'
import { rememberVisitorTimeZone, visitorTimeZone } from './visitor-time-zone.ts'
import { WaitlistJoin } from './WaitlistJoin.tsx'
import {
  loadWaitlistSuggestion,
  parseWaitlistLink,
  type WaitlistLink,
  waitlistPreviewActive,
} from './waitlist-link.ts'
import { waitlistOfferEnabled } from './waitlist-window.ts'

/** /{handle}/{slug}: pick a time, fill in the form, get the confirmation. */
export function TeamBookingPage() {
  return <BookingPage team />
}

/** One-time capabilities stay in the path and are never accepted from query parameters. */
export function OneTimeBookingPage() {
  const { token } = useParams()
  const { pathname } = useLocation()
  if (
    !token ||
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    pathname.startsWith('/embed/') ||
    window.parent !== window
  )
    return <OneTimeLinkUnavailable />
  return (
    <VisitorTimePreferencesProvider>
      <OneTimeBookingPageContent key={token} token={token} />
    </VisitorTimePreferencesProvider>
  )
}

function OneTimeLinkUnavailable() {
  const { t } = useI18n()
  usePageTitle('This booking link is unavailable')
  return (
    <PublicLayout>
      <div className="card public-card">
        <FocusHeading>{t('This booking link is unavailable')}</FocusHeading>
        <p>{t('Contact the host for a new booking link.')}</p>
      </div>
    </PublicLayout>
  )
}

function OneTimeBookingPageContent({ token }: { token: string }) {
  const { t, ui } = useI18n()
  const load = useCallback((signal: AbortSignal) => getOneTimeBookingPage(token, signal), [token])
  const [state, reload] = useRequest(load)
  usePageTitle(
    state.status === 'ready'
      ? literal(`${state.data.eventType.title} · ${state.data.eventType.host.name}`)
      : 'Booking',
  )
  if (state.status === 'loading')
    return (
      <PublicLayout wide languageDisabled>
        <PublicStatus>{t('Loading…')}</PublicStatus>
      </PublicLayout>
    )
  if (state.status === 'error') {
    if (codeOf(state.error) === 'one_time_link_not_found') return <OneTimeLinkUnavailable />
    return (
      <PublicLayout>
        <div className="card public-card">
          <p role="alert">{ui(failureMessage(state.error))}</p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      </PublicLayout>
    )
  }
  const { eventType, prefill } = state.data
  return <BookingFlow event={eventType} oneTimeToken={token} prefill={prefill} />
}

export function BookingPage({ team = false }: { team?: boolean } = {}) {
  const params = useParams()
  const location = useLocation()
  const embedded = useEmbedded()
  const bookingFrame = useBookingFrame()
  const rawHandle = (team ? params.teamSlug : params.handle) ?? ''
  const rawSlug = params.slug ?? ''
  const handle = team ? teamSlug(rawHandle) : normalizedHandle(rawHandle)
  const slug = normalizedSlug(rawSlug)
  const waitlist = useMemo(
    () => parseWaitlistLink(params.waitlistToken, params.suggestedStart, params.previewExpiresAt),
    [params.waitlistToken, params.suggestedStart, params.previewExpiresAt],
  )
  const directLink = useMemo(
    () =>
      !embedded && !params.waitlistToken && (window.parent === window || bookingFrame)
        ? {
            identity: `${location.key}/${location.pathname}${location.search}`,
            intent: parseSlotLink(location.search, window.location.origin + location.pathname),
          }
        : undefined,
    [
      embedded,
      bookingFrame,
      params.waitlistToken,
      location.key,
      location.pathname,
      location.search,
    ],
  )
  if (handle === undefined || slug === undefined) return <PublicNotFound what="event" />
  if (handle !== rawHandle || slug !== rawSlug)
    return (
      <Navigate
        to={`${embedded ? '/embed' : ''}${team ? '/team' : ''}/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}${params.waitlistToken !== undefined ? `/waitlist/${encodeURIComponent(params.waitlistToken)}/${encodeURIComponent(params.suggestedStart ?? '')}/${encodeURIComponent(params.previewExpiresAt ?? '')}` : ''}${location.search}`}
        replace
      />
    )
  return (
    <VisitorTimePreferencesProvider memoryOnly={bookingFrame}>
      <BookingPageContent
        key={`${team}/${handle}/${slug}/${params.waitlistToken !== undefined ? `waitlist/${params.waitlistToken}/${params.suggestedStart}/${params.previewExpiresAt}` : 'ordinary'}`}
        handle={handle}
        slug={slug}
        team={team}
        waitlist={waitlist}
        directLink={directLink}
      />
    </VisitorTimePreferencesProvider>
  )
}

function BookingPageContent({
  handle,
  slug,
  team,
  waitlist,
  directLink,
}: {
  handle: string
  slug: string
  team: boolean
  waitlist?: WaitlistLink | undefined
  directLink?: DirectLink | undefined
}) {
  const { t, ui } = useI18n()

  const requestIdentity = directLink?.identity ?? ''
  const eventLoaded = useRef(false)
  const [retry, setRetry] = useState(0)
  const [initialRead, setInitialRead] = useState<
    RequestState<PublicEventType> & { identity: string }
  >({ status: 'loading', identity: requestIdentity })
  // Once the form exists, it owns refreshes and drafts. Before that point, a new
  // query must supersede even the very first metadata read (including its errors).
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly repeats an unsuccessful initial read
  useEffect(() => {
    if (eventLoaded.current) return
    const controller = new AbortController()
    setInitialRead({ status: 'loading', identity: requestIdentity })
    getEventType(handle, slug, controller.signal, team).then(
      (data) => {
        if (controller.signal.aborted) return
        eventLoaded.current = true
        setInitialRead({ status: 'ready', data, identity: requestIdentity })
      },
      (error) => {
        if (!controller.signal.aborted)
          setInitialRead({ status: 'error', error, identity: requestIdentity })
      },
    )
    return () => controller.abort()
  }, [handle, slug, team, requestIdentity, retry])
  const state =
    initialRead.status === 'ready' || initialRead.identity === requestIdentity
      ? initialRead
      : { status: 'loading' as const }
  const reload = () => setRetry((value) => value + 1)
  const embedded = useEmbedded()
  const allowEmbedParent =
    state.status === 'ready' && !state.data.payment && state.data.allowEmbedParentRedirect === true
  const loaded = state.status !== 'loading'
  useEffect(() => {
    if (embedded && loaded) notifyEmbedReady(allowEmbedParent)
  }, [embedded, loaded, allowEmbedParent])
  usePageTitle(
    state.status === 'ready' ? literal(`${state.data.title} · ${state.data.host.name}`) : 'Booking',
  )

  if (state.status === 'loading') {
    return (
      <PublicLayout wide languageDisabled>
        <PublicStatus>{t('Loading…')}</PublicStatus>
      </PublicLayout>
    )
  }
  if (state.status === 'error') {
    if (codeOf(state.error) === 'event_type_not_found') return <PublicNotFound what="event" />
    return (
      <PublicLayout>
        <div className="card public-card">
          <p role={directLink && directLink.intent.status !== 'none' ? 'status' : 'alert'}>
            {ui(
              directLink && directLink.intent.status !== 'none'
                ? 'We could not check this time. Please try again.'
                : failureMessage(state.error),
            )}
          </p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      </PublicLayout>
    )
  }
  return (
    <BookingFlow
      event={state.data}
      handle={handle}
      slug={slug}
      team={team}
      waitlist={waitlist}
      directLink={directLink}
    />
  )
}

const EMPTY_FORM: BookingFormValues = { name: '', email: '', guests: [], answers: {} }

interface Confirmed extends PublicBookingResult {
  /** An earlier attempt made this booking; its manage token cannot be shown again. */
  replayed: boolean
  timeZone: string
}

type BookingEvent = PublicEventType | OneTimeBookingPageData['eventType']

// Keep the draft during metadata refreshes, but never revive a grant after failure or abort.
function clearAttributionGrant(event: BookingEvent): BookingEvent {
  return event.hideAttribution === true ? { ...event, hideAttribution: false } : event
}

interface DirectLink {
  identity: string
  intent: SlotIntent
}
type BookingAddress =
  | { oneTimeToken: string; handle?: never; slug?: never; team?: never }
  | { oneTimeToken?: never; handle: string; slug: string; team: boolean }

function BookingFlow({
  event: initialEvent,
  handle = '',
  slug = '',
  team = !!initialEvent.team,
  oneTimeToken,
  prefill,
  waitlist,
  directLink,
}: {
  event: BookingEvent
  prefill?: { name: string | null; email: string | null }
  waitlist?: WaitlistLink | undefined
  directLink?: DirectLink | undefined
} & BookingAddress) {
  const { t, ui, requested, explicit, formatLocale } = useI18n()

  const embedded = useEmbedded()
  const bookingFrame = useBookingFrame()
  const navigate = useNavigate()
  const browserFormatLocale = useMemo(preferredLocale, [])
  const locale = formatLocale ?? browserFormatLocale
  const [timeZone, setTimeZone] = useState(() =>
    bookingFrame ? detectTimeZone() : visitorTimeZone(detectTimeZone()),
  )
  const [now, setNow] = useState(currentTime)
  const [event, setEvent] = useState(initialEvent)
  const [durationMinutes, setDurationMinutes] = useState(event.durationMinutes)
  const payment = 'payment' in event ? event.payment : undefined
  const price = payment?.prices.find((entry) => entry.durationMinutes === durationMinutes)
  const paymentAvailable = 'paymentAvailable' in event && event.paymentAvailable === true
  const bookingPath = `${team ? '/team' : ''}/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}`
  const [durationRefresh, setDurationRefresh] = useState<
    { status: 'loading' } | { status: 'error'; message: UiText } | null
  >(null)
  const refreshController = useRef<AbortController | null>(null)
  useEffect(() => () => refreshController.current?.abort(), [])
  const hasDurationChoices = (event.allowedDurationsMinutes?.length ?? 0) > 1
  const [selection, setSelection] = useState<{ slot: Slot; picked: boolean } | null>(null)
  const slot = selection?.slot ?? null
  const [pickerPosition, setPickerPosition] = useState<SlotPickerPosition | null>(null)
  const [version, setVersion] = useState(0)
  const [notice, setNotice] = useState<UiText | null>(null)
  const [backToPicker, setBackToPicker] = useState(false)
  const [values, setValues] = useState<BookingFormValues>(() => ({
    ...EMPTY_FORM,
    name: prefill?.name ?? '',
    email: prefill?.email ?? '',
  }))
  const [serverErrors, setServerErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<UiText | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)
  const [confirmed, setConfirmed] = useState<Confirmed | null>(null)
  const [seriesConfirmed, setSeriesConfirmed] = useState<BookingSeriesCreation | null>(null)
  const [gone, setGone] = useState(false)
  // One Idempotency-Key per booking attempt: resending the same request (after a network
  // error or a lost answer) reuses it, so the server answers with the booking it may already
  // have made instead of booking twice. Language changes preserve that attempt; changing
  // booking details starts a new attempt in the interface language selected at submission.
  const attempt = useRef<{ key: string; details: string; body: CreateBooking } | null>(null)
  const seriesAttempt = useRef<{ key: string; details: string; body: CreateBookingSeries } | null>(
    null,
  )
  const [seriesDraft, setSeriesDraft] = useState<SeriesSelection>({
    pattern: '',
    count: 2,
    lastWeekday: false,
  })
  const recurrence =
    !embedded && !oneTimeToken && !waitlist && 'recurrence' in event ? event.recurrence : undefined
  const seriesSelection: SeriesSelection = {
    ...seriesDraft,
    pattern: recurrence?.allowedPatterns.find((pattern) => pattern === seriesDraft.pattern) ?? '',
    count: Math.min(seriesDraft.count, recurrence?.maxOccurrences ?? 2),
  }
  const isSeries = Boolean(seriesSelection.pattern)
  const seriesStatusId = useId()
  const {
    state: seriesPreview,
    check: checkSeries,
    reset: resetSeries,
    invalidate: invalidateSeries,
  } = useSeriesPreview(handle, slug, team)
  const bookableSeries =
    seriesPreview.status === 'ready' && seriesPreview.preview.canBook ? seriesPreview : null
  const directController = useRef<AbortController | null>(null)
  const [directState, setDirectState] = useState<{
    identity: string
    status: 'loading' | 'error' | 'selected' | 'done'
  }>({ identity: '', status: 'done' })
  const [directRetry, setDirectRetry] = useState(0)
  const directFlow = directLink !== undefined && directLink.intent.status !== 'none'
  // Hide the previous form synchronously on query navigation, before effects run.
  const directPending =
    !!directLink &&
    (directState.identity !== directLink.identity
      ? directLink.intent.status !== 'none' || directState.identity !== ''
      : directState.status === 'loading')
  const directError =
    directState.identity === directLink?.identity && directState.status === 'error'
  function dismissDirect() {
    directController.current?.abort()
    if (directLink) setDirectState({ identity: directLink.identity, status: 'done' })
  }
  const refreshDurations = useCallback(async () => {
    attempt.current = null
    resetSeries()
    setSelection(null)
    setBackToPicker(true)
    refreshController.current?.abort()
    const controller = new AbortController()
    refreshController.current = controller
    setEvent(clearAttributionGrant)
    setDurationRefresh({ status: 'loading' })
    try {
      const updated = oneTimeToken
        ? (await getOneTimeBookingPage(oneTimeToken, controller.signal)).eventType
        : await getEventType(handle, slug, controller.signal, team)
      if (controller.signal.aborted) return
      // Keep the invitee's draft in this flow while replacing stale choices and slots.
      setEvent(updated)
      setValues((current) =>
        current.locationOptionId !== undefined &&
        !updated.locations?.some((option) => option.id === current.locationOptionId)
          ? { ...current, locationOptionId: undefined, inviteePhone: undefined }
          : current,
      )
      setDurationMinutes(updated.durationMinutes)
      setNow(currentTime())
      setVersion((v) => v + 1)
      setDurationRefresh(null)
    } catch (err) {
      if (controller.signal.aborted) return
      if (codeOf(err) === 'event_type_not_found' || codeOf(err) === 'one_time_link_not_found')
        setGone(true)
      else setDurationRefresh({ status: 'error', message: failureMessage(err) })
    }
  }, [handle, slug, team, oneTimeToken, resetSeries])
  const chosenLocation = selectedLocation(event.locations ?? [], values.locationOptionId)
  const locationOptionId = chosenLocation?.id
  // Omitted choices preserve the existing automatic-conference behavior for singletons.
  const requestedLocationOptionId =
    (event.locations?.length ?? 0) > 1 ? locationOptionId : undefined
  const loadSlots = useMemo<SlotLoader>(() => {
    const duration = hasDurationChoices || directFlow ? durationMinutes : undefined
    const load = oneTimeToken
      ? oneTimeLinkSlots(oneTimeToken, duration, requestedLocationOptionId)
      : eventSlots(handle, slug, team, duration, requestedLocationOptionId)
    return async (start, end, signal) => {
      try {
        return await load(start, end, signal)
      } catch (err) {
        if (!signal.aborted && codeOf(err) === 'one_time_link_not_found') {
          setGone(true)
          return []
        }
        if (
          signal.aborted ||
          !(err instanceof PublicRequestError) ||
          !['invalid_duration', 'invalid_location_choice'].includes(codeOf(err) ?? '')
        )
          throw err
        setNotice(
          directFlow && codeOf(err) === 'invalid_duration'
            ? 'This meeting length is no longer offered. Please choose a time again.'
            : bookingErrors(err, event.questions).form,
        )
        await refreshDurations()
        return []
      }
    }
  }, [
    handle,
    slug,
    team,
    oneTimeToken,
    durationMinutes,
    hasDurationChoices,
    requestedLocationOptionId,
    directFlow,
    event.questions,
    refreshDurations,
  ])

  // Ordinary address links are read-only suggestions. Each navigation gets a fresh
  // public metadata/availability read, with an abort guard even if fetch ignores abort.
  // A manual edit consumes this intent; rerenders and picker refreshes cannot replay it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: zone is presentation only; retry explicitly revalidates the same intent
  useEffect(() => {
    if (!directLink) return
    const { identity, intent } = directLink
    const controller = new AbortController()
    directController.current?.abort()
    directController.current = controller
    refreshController.current?.abort()
    setDurationRefresh(null)
    attempt.current = null
    seriesAttempt.current = null
    resetSeries()
    setSelection(null)
    setConfirmed(null)
    setSeriesConfirmed(null)
    setGone(false)
    setFormError(null)
    setNotice(null)
    const done = (message?: UiText) => {
      if (message) setNotice(message)
      setBackToPicker(intent.status !== 'none')
      setDirectState({ identity, status: 'done' })
    }
    if (intent.status === 'none') done()
    else if (intent.status === 'invalid')
      done('We could not use the time details in this link. Please choose a time.')
    else {
      setEvent(clearAttributionGrant)
      setDirectState({ identity, status: 'loading' })
      // The picker independently bounds the restored date to its navigable window.
      const day = dateKeyIn(Date.parse(intent.start), timeZone)
      setPickerPosition(
        Date.parse(intent.start) >= currentTime() ? { month: monthOf(day), day } : null,
      )
      void (async () => {
        try {
          const updated = await getEventType(handle, slug, controller.signal, team)
          if (controller.signal.aborted) return
          setEvent(updated)
          const allowed = updated.allowedDurationsMinutes ?? [updated.durationMinutes]
          if (!allowed.includes(intent.durationMinutes)) {
            setDurationMinutes(updated.durationMinutes)
            done('This meeting length is no longer offered. Please choose a time again.')
            return
          }
          setDurationMinutes(intent.durationMinutes)
          const slots = await eventSlots(
            handle,
            slug,
            team,
            intent.durationMinutes,
          )(intent.start, intent.end, controller.signal)
          if (controller.signal.aborted) return
          const offered = slots.find(
            (candidate) =>
              Date.parse(candidate.start) === Date.parse(intent.start) &&
              Date.parse(candidate.end) === Date.parse(intent.end),
          )
          if (offered) {
            setSelection({ slot: offered, picked: false })
            setDirectState({ identity, status: 'selected' })
          } else done('That time is no longer available. Please pick another one.')
        } catch (error) {
          if (controller.signal.aborted) return
          if (codeOf(error) === 'event_type_not_found') setGone(true)
          else if (codeOf(error) === 'invalid_duration') {
            done('This meeting length is no longer offered. Please choose a time again.')
            await refreshDurations()
          } else setDirectState({ identity, status: 'error' })
        }
      })()
    }
    return () => controller.abort()
  }, [directLink, directRetry, handle, slug, team, refreshDurations, resetSeries])

  // A suggested time is a preview, never a hold. Read normal availability before
  // opening the ordinary form; the booking transaction checks it again on submit.
  const [suggestion, setSuggestion] = useState(waitlist ? 'loading' : 'done')
  useEffect(() => {
    if (!waitlist) return
    if (!waitlistPreviewActive(waitlist, currentTime())) {
      setNotice('These suggestions have expired. Check the currently available times.')
      setSuggestion('done')
      return
    }
    const controller = new AbortController()
    setSuggestion('loading')
    loadWaitlistSuggestion(
      eventSlots(handle, slug, team),
      waitlist.start,
      initialEvent.durationMinutes,
      controller.signal,
    ).then(
      (offered) => {
        if (controller.signal.aborted) return
        if (!waitlistPreviewActive(waitlist, currentTime())) {
          setNotice('These suggestions have expired. Check the currently available times.')
          setSuggestion('done')
          return
        }
        if (offered) setSelection({ slot: offered, picked: false })
        else setNotice('That time is no longer available. Please pick another one.')
        setSuggestion('done')
      },
      (error) => {
        if (controller.signal.aborted) return
        setNotice(failureMessage(error))
        setSuggestion('done')
      },
    )
    return () => controller.abort()
  }, [waitlist, handle, slug, team, initialEvent.durationMinutes])

  if (gone) return oneTimeToken ? <OneTimeLinkUnavailable /> : <PublicNotFound what="event" />
  // Abort outstanding decorative reads on submit and don't restart them on
  // confirmation. A late invalidation could erase the only management link.
  const confirmationEvent =
    bookingFrame && event.branding
      ? { ...event, branding: { ...event.branding, logoUrl: null } }
      : event
  if (confirmed && !directPending)
    return (
      <Confirmation event={confirmationEvent} confirmed={confirmed} locale={locale} team={team} />
    )
  if (seriesConfirmed && !directPending)
    return (
      <BookingSeriesConfirmation
        event={confirmationEvent}
        result={seriesConfirmed}
        locale={locale}
        timeZone={timeZone}
      />
    )

  function pick(chosen: Slot) {
    dismissDirect()
    // A different time starts a new intent, even if they later return to the old time.
    if (attempt.current && attempt.current.body.start !== chosen.start) attempt.current = null
    const previousStart = seriesAttempt.current?.body.expectedPreview.occurrences[0]?.start
    if (previousStart && Date.parse(previousStart) !== Date.parse(chosen.start))
      seriesAttempt.current = null
    resetSeries()
    setSelection({ slot: chosen, picked: true })
    setNotice(null)
    setFormError(null)
  }

  function changeTime() {
    if (inFlight.current) return
    dismissDirect()
    resetSeries()
    setSelection(null)
    setNow(currentTime())
    setBackToPicker(true)
  }

  function changeSeries(next: SeriesSelection) {
    setSeriesDraft(next)
    resetSeries()
    setFormError(null)
  }

  function previewSeries() {
    const pattern = seriesSelection.pattern
    if (!recurrence || !slot || !pattern || inFlight.current) return
    setFormError(null)
    void checkSeries(async (signal) => {
      let policy = recurrence
      if (seriesPreview.status === 'stale') {
        setEvent(clearAttributionGrant)
        const updated = await getEventType(handle, slug, signal, team)
        if (signal.aborted) return null
        setEvent(updated)
        const current = updated.recurrence
        if (
          !current?.allowedPatterns.includes(pattern) ||
          seriesSelection.count > current.maxOccurrences ||
          !(updated.allowedDurationsMinutes ?? [updated.durationMinutes]).includes(durationMinutes)
        ) {
          setSelection(null)
          setDurationMinutes(updated.durationMinutes)
          setBackToPicker(true)
          setNotice('The series preview changed. Check the dates again before booking.')
          setVersion((value) => value + 1)
          return null
        }
        policy = current
      }
      return seriesPreviewInput(
        { ...seriesSelection, pattern },
        slot.start,
        policy.timeZone,
        durationMinutes,
      )
    })
  }

  async function submit() {
    if (!slot || inFlight.current || directPending || directError) return
    if (isSeries && !bookableSeries) return
    if (
      payment &&
      (!price || !paymentAvailable || embedded || bookingFrame || oneTimeToken || team)
    )
      return
    const guests = guestsFor(values.guests)
    const bookingDetails: Omit<CreateBooking, 'start'> = {
      ...(requestedLocationOptionId && { locationOptionId: requestedLocationOptionId }),
      ...((chosenLocation?.askInvitee ||
        (payment && event.smsRemindersEnabled && values.smsConsent)) && {
        inviteePhone: values.inviteePhone?.replace(/[ ().-]/g, ''),
        smsConsent: values.smsConsent ?? false,
      }),
      invitee: {
        name: values.name.trim(),
        email: values.email.trim(),
        timeZone,
      },
      ...(guests.length > 0 && { guests }),
      ...(event.questions.length > 0 && {
        responses: responsesFor(event.questions, values.answers),
      }),
    }
    const inviteeLocale = bookingLocale(
      explicit ??
        (interfaceLanguage(browserFormatLocale) === requested ? browserFormatLocale : requested),
    )
    const directRequest = directController.current
    inFlight.current = true
    setSubmitting(true)
    setFormError(null)
    setServerErrors({})
    try {
      if (isSeries && bookableSeries) {
        const {
          timeZone: seriesZone,
          eventRevision,
          rule,
          durationMinutes,
          occurrences,
        } = bookableSeries.preview
        const body: CreateBookingSeries = {
          ...bookingDetails,
          ...bookableSeries.request,
          rule,
          durationMinutes,
          expectedPreview: {
            timeZone: seriesZone,
            eventRevision,
            rule,
            durationMinutes,
            occurrences: occurrences.map(({ ordinal, localStart, start, end, offset }) => ({
              ordinal,
              localStart,
              start,
              end,
              offset,
            })),
          },
        }
        const details = JSON.stringify(body)
        // A lost response must be retried with both the same key and the same payload.
        if (seriesAttempt.current?.details !== details) {
          if (inviteeLocale) body.invitee.locale = inviteeLocale
          seriesAttempt.current = { key: randomKey(), details, body }
        }
        const result = await createBookingSeries(
          handle,
          slug,
          team,
          seriesAttempt.current.body,
          seriesAttempt.current.key,
        )
        if (directController.current === directRequest) setSeriesConfirmed(result)
        return
      }
      const body: CreateBooking = {
        ...bookingDetails,
        ...(embedded && { source: 'embed' as const }),
        start: slot.start,
        ...(waitlist && !payment && { waitlistToken: waitlist.token }),
        ...((hasDurationChoices || directFlow) && { durationMinutes }),
      }
      const details = JSON.stringify(body)
      if (attempt.current?.details !== details) {
        if (inviteeLocale) body.invitee.locale = inviteeLocale
        attempt.current = { key: randomKey(), details, body }
      }
      if (payment && price) {
        const {
          start,
          durationMinutes,
          locationOptionId,
          invitee,
          responses,
          inviteePhone,
          smsConsent,
        } = attempt.current.body
        const { checkoutUrl, statusToken } = await startPublicCheckout(
          handle,
          slug,
          {
            start,
            durationMinutes,
            locationOptionId,
            invitee,
            responses,
            inviteePhone,
            smsConsent,
            expectedAmountMinor: price.amountMinor,
            expectedCurrency: payment.currency,
          },
          attempt.current.key,
        )
        rememberCheckout({ token: statusToken, bookingPath })
        if (checkoutUrl) window.location.assign(checkoutUrl)
        else navigate(CHECKOUT_RETURN_PATH)
        return
      }
      const { result, replayed } = oneTimeToken
        ? await createOneTimeLinkBooking(oneTimeToken, attempt.current.body, attempt.current.key)
        : await createBooking(handle, slug, attempt.current.body, attempt.current.key, team)
      setConfirmed({ ...result, replayed, timeZone })
    } catch (err) {
      if (isSeries && directController.current !== directRequest) return
      const code = codeOf(err)
      if (
        isSeries &&
        (code === 'series_changed' ||
          code === 'series_unavailable' ||
          code === 'idempotency_key_reused')
      ) {
        seriesAttempt.current = null
        invalidateSeries(
          'stale',
          'The series preview changed. Check the dates again before booking.',
        )
      } else if (
        isSeries &&
        (code === 'calendar_sync_unavailable' ||
          code === 'series_check_unavailable' ||
          (err instanceof PublicRequestError && (err.status === 401 || err.status === 403)))
      ) {
        invalidateSeries('error', unknownSeriesAvailability)
      } else if (
        isSeries &&
        (code === 'recurrence_not_supported' || code === 'invalid_recurrence')
      ) {
        seriesAttempt.current = null
        invalidateSeries(
          'stale',
          'This series cannot be previewed with those choices. Change your selection and try again.',
        )
      } else if (isSeries && (!(err instanceof PublicRequestError) || err.status >= 500)) {
        setFormError(
          'We could not confirm the result. Try again to check the same booking request.',
        )
      } else if (!(err instanceof PublicRequestError)) {
        // Offline, or the answer was lost: the same request will reuse the same key.
        setFormError(msg('{0} Your booking is not confirmed yet.', { '0': failureMessage(err) }))
      } else if (
        code === 'slot_taken' ||
        code === 'slot_unavailable' ||
        code === 'booking_changed'
      ) {
        attempt.current = null
        setSelection(null)
        setBackToPicker(true)
        setNotice(
          code === 'slot_taken' && !directFlow
            ? 'Someone else just booked that time. Please pick another one.'
            : 'That time is no longer available. Please pick another one.',
        )
        setNow(currentTime())
        setVersion((v) => v + 1)
      } else if (
        code === 'invalid_location_choice' ||
        (code === 'invalid_invitee_phone' &&
          !chosenLocation?.askInvitee &&
          !(event.smsRemindersEnabled && values.smsConsent))
      ) {
        setNotice(
          code === 'invalid_location_choice'
            ? 'Choose one of the available locations.'
            : 'The meeting location has changed. Please choose a time again.',
        )
        await refreshDurations()
      } else if (code === 'payment_price_changed' || code === 'payment_required') {
        setNotice('The price has changed. Review the updated price and choose a time again.')
        await refreshDurations()
      } else if (code === 'paid_bookings_disabled') {
        setFormError('Online payment is temporarily unavailable. Please contact the host.')
      } else if (payment && code?.startsWith('payment_checkout_')) {
        setFormError(
          'We couldn’t open Stripe Checkout. Try again to continue this payment attempt.',
        )
      } else if (code === 'invalid_duration') {
        setNotice(
          directFlow
            ? 'This meeting length is no longer offered. Please choose a time again.'
            : bookingErrors(err, event.questions, values.guests).form,
        )
        await refreshDurations()
      } else if (code === 'event_type_not_found' || code === 'one_time_link_not_found') {
        setGone(true)
      } else if (code === 'idempotency_key_reused') {
        attempt.current = null
        setFormError('Something went wrong with this attempt. Please try again.')
      } else if (err.status === 429 || err.status >= 500) {
        setFormError(failureMessage(err))
      } else {
        const mapped = bookingErrors(err, event.questions, values.guests)
        const { timeZone: zoneError, ...fields } = mapped.fields
        const message =
          isSeries && mapped.form && typeof mapped.form === 'object' && 'literal' in mapped.form
            ? failureMessage(err)
            : mapped.form
        setServerErrors(fields)
        setFormError(
          zoneError
            ? msg(
                'Your time zone ({0}) was not accepted. Change the time, pick another time zone and try again.',
                { '0': zoneName(timeZone) },
              )
            : (message ?? (Object.keys(fields).length ? 'Check the highlighted fields.' : null)),
        )
      }
    } finally {
      inFlight.current = false
      setSubmitting(false)
    }
  }

  return (
    <PublicLayout
      wide
      branding={submitting ? confirmationEvent.branding : event.branding}
      hideAttribution={!directPending && !directError && !durationRefresh && event.hideAttribution}
      embedBookingPath={embedded && !payment ? bookingPath : undefined}
      timeDisplay
    >
      <div className="booking-layout booking-page">
        <BookingEventInfo
          event={event}
          durationMinutes={durationMinutes}
          chosenLocation={chosenLocation}
          team={team}
        >
          {slot && !directPending && !directError && (
            <BookingSelectedTime
              slot={slot}
              hostTimeZone={bookingHostTimeZone(event)}
              timeZone={timeZone}
              locale={locale}
              directFlow={directFlow}
              submitting={submitting}
              onChangeTime={changeTime}
            />
          )}
        </BookingEventInfo>
        <div className="booking-main">
          {waitlist && (
            <p className="muted">
              {t(
                'If you are still on the waitlist, you can keep waiting until your original deadline. No time is reserved.',
              )}
            </p>
          )}
          {payment && (embedded || bookingFrame) ? (
            <a className="button" href={bookingPath} target="_blank" rel="noopener noreferrer">
              {t('Open booking page to pay')}
            </a>
          ) : payment && !paymentAvailable ? (
            <PublicStatus>
              {t('Online payment is temporarily unavailable. Please contact the host.')}
            </PublicStatus>
          ) : directPending || directError ? (
            <section className="details-step" aria-label={t('Pick a time')}>
              <PublicStatus>
                {t(
                  directPending
                    ? 'Checking the suggested time…'
                    : 'We could not check this time. Please try again.',
                )}
              </PublicStatus>
              {directError && (
                <button
                  type="button"
                  className="button"
                  onClick={() => setDirectRetry((value) => value + 1)}
                >
                  {t('Try again')}
                </button>
              )}
              <button type="button" className="button" onClick={changeTime} disabled={submitting}>
                {t('Change time')}
              </button>
            </section>
          ) : suggestion === 'loading' ? (
            <PublicStatus>{t('Loading…')}</PublicStatus>
          ) : durationRefresh ? (
            <section className="details-step" aria-labelledby="duration-refresh-heading">
              <FocusHeading level={2} id="duration-refresh-heading" className="step-title">
                {t('Pick a time')}
              </FocusHeading>
              <p role="status">{ui(notice)}</p>
              {durationRefresh.status === 'loading' ? (
                <PublicStatus>{t('Loading…')}</PublicStatus>
              ) : (
                <>
                  <p role="alert">{ui(durationRefresh.message)}</p>
                  <button type="button" className="button" onClick={refreshDurations}>
                    {t('Try again')}
                  </button>
                </>
              )}
            </section>
          ) : slot ? (
            <BookingDetailsStep
              headingId="details-heading"
              scrollToStart={!embedded && selection?.picked === true}
            >
              {directState.status === 'selected' && (
                <p role="status">
                  {t(
                    payment
                      ? 'The suggested time is selected. Review the details before continuing to payment.'
                      : 'The suggested time is selected. Review the details and confirm your booking.',
                  )}
                </p>
              )}
              {(prefill?.name || prefill?.email) && (
                <p className="hint">
                  {t('These details were filled in for convenience. You can change them.')}
                </p>
              )}
              {payment && (
                <p className="hint">
                  {t(
                    'You’ll pay securely on Stripe. Your booking is confirmed only after Hourmere receives the payment. If you cancel the booking, a full refund is requested.',
                  )}
                </p>
              )}
              {recurrence && (
                <BookingSeriesOptions
                  recurrence={recurrence}
                  selection={seriesSelection}
                  start={slot.start}
                  disabled={submitting}
                  onChange={changeSeries}
                />
              )}
              {isSeries && (
                <BookingSeriesPreviewPanel
                  id={seriesStatusId}
                  state={seriesPreview}
                  locale={locale}
                  timeZone={timeZone}
                  submitting={submitting}
                  onCheck={previewSeries}
                />
              )}
              <BookingForm
                locations={event.locations}
                smsRemindersEnabled={event.smsRemindersEnabled}
                allowGuests={event.allowGuests}
                questions={event.questions}
                values={values}
                onChange={(next) => {
                  if (
                    selectedLocation(event.locations ?? [], next.locationOptionId)?.id !==
                    locationOptionId
                  ) {
                    dismissDirect()
                    attempt.current = null
                    resetSeries()
                    setSelection(null)
                  }
                  setValues(next)
                  setServerErrors({})
                }}
                serverErrors={serverErrors}
                formError={formError}
                submitting={submitting}
                paid={Boolean(payment)}
                series={isSeries}
                {...(isSeries &&
                  seriesPreview.status !== 'idle' && { submissionDisabledBy: seriesStatusId })}
                {...((!isSeries || bookableSeries) && { onSubmit: submit })}
              />
            </BookingDetailsStep>
          ) : (
            <SlotPicker
              renderWaitlist={
                !isSeries &&
                waitlistOfferEnabled(
                  Boolean(oneTimeToken),
                  'waitlist' in event ? event.waitlist?.enabled : undefined,
                  durationMinutes === event.durationMinutes,
                )
                  ? (window) => (
                      <WaitlistJoin
                        key={`${window.start}/${window.end}/${window.timeZone}`}
                        handle={handle}
                        slug={slug}
                        team={team}
                        window={window}
                        locale={locale}
                        onRefresh={() => void refreshDurations()}
                      />
                    )
                  : undefined
              }
              load={loadSlots}
              durationMinutes={durationMinutes}
              afterTitle={
                <>
                  {recurrence && (
                    <BookingSeriesOptions
                      recurrence={recurrence}
                      selection={seriesSelection}
                      disabled={submitting}
                      onChange={changeSeries}
                    />
                  )}
                  <BookingOptions
                    event={event}
                    durationMinutes={durationMinutes}
                    locationOptionId={locationOptionId}
                    onLocationChange={(id) => {
                      dismissDirect()
                      attempt.current = null
                      resetSeries()
                      setSelection(null)
                      setValues((current) => ({
                        ...current,
                        locationOptionId: id,
                        inviteePhone: '',
                      }))
                      setNotice(null)
                      setFormError(null)
                    }}
                    onDurationChange={(minutes) => {
                      dismissDirect()
                      attempt.current = null
                      resetSeries()
                      setSelection(null)
                      setDurationMinutes(minutes)
                      setNotice(null)
                      setFormError(null)
                    }}
                    showWaitlistHint={
                      !isSeries &&
                      waitlistOfferEnabled(
                        Boolean(oneTimeToken),
                        'waitlist' in event ? event.waitlist?.enabled : undefined,
                      )
                    }
                  />
                </>
              }
              timeZone={timeZone}
              showTimeZoneIcon
              onTimeZoneChange={(zone) => {
                if (!bookingFrame) rememberVisitorTimeZone(zone)
                setTimeZone(zone)
              }}
              locale={locale}
              now={now}
              selected={slot}
              initialPosition={pickerPosition}
              onPositionChange={setPickerPosition}
              onSelect={pick}
              version={version}
              focusTitle={backToPicker}
              notice={notice}
              noticeRole={directFlow ? 'status' : 'alert'}
            />
          )}
        </div>
      </div>
    </PublicLayout>
  )
}

function Confirmation({
  event,
  confirmed,
  locale,
  team,
}: {
  event: BookingEvent
  confirmed: Confirmed
  locale: string
  team: boolean
}) {
  const { t, text, ui, locale: language } = useI18n()

  usePageTitle('Booking confirmed')
  const redirectDescription = useId()
  const embedded = useEmbedded()
  const bookingFrame = useBookingFrame()
  const notified = useRef(false)
  useEffect(() => {
    if (
      embedded &&
      !notified.current &&
      confirmed.booking.source !== 'import' &&
      confirmed.booking.managementPolicy !== 'local_only_read_only'
    ) {
      notified.current = true
      notifyEmbedBooked()
    }
  }, [embedded, confirmed.booking.source, confirmed.booking.managementPolicy])
  const { booking: initialBooking, manageToken, replayed, timeZone } = confirmed
  const [booking, setBooking] = useState(initialBooking)
  const ended = Date.parse(booking.end) <= currentTime()
  const canCancel = booking.status === 'confirmed' && Date.parse(booking.start) > currentTime()
  const invitee = booking.attendees.find((a) => a.isBooker)
  const guests = booking.attendees.filter((a) => !a.isBooker)
  const hostDisplayName =
    booking.assignedHost === null
      ? undefined
      : booking.assignedHost
        ? booking.assignedHost.name.trim() || undefined
        : event.host.name
  const hostName =
    hostDisplayName ?? t(booking.assignedHost === null ? 'Host no longer available' : 'Host')
  const hostText = hostDisplayName === undefined ? hostName : <bdi>{hostName}</bdi>
  const hostDetail = booking.assignedHost ? (
    <UserContentMessage
      message="{name} ({detail})"
      values={{ name: hostName }}
      otherValues={{ detail: zoneName(booking.assignedHost.timeZone) }}
      renderValues={{ name: hostText }}
    />
  ) : (
    hostText
  )
  const title = t('{event} with {host}', { event: event.title, host: hostName })
  if (booking.source === 'import' || booking.managementPolicy === 'local_only_read_only') {
    return (
      <PublicLayout branding={event.branding} hideAttribution={event.hideAttribution}>
        <PublicStatus>
          {t('This imported booking is read-only and managed in the original system.')}
        </PublicStatus>
      </PublicLayout>
    )
  }
  return (
    <PublicLayout branding={event.branding} hideAttribution={event.hideAttribution} timeDisplay>
      <div className="card public-card confirmation">
        {booking.status === 'confirmed' && !ended && booking.conference?.status !== 'failed' && (
          <span className="confirmation-indicator" aria-hidden="true">
            ✓
          </span>
        )}
        <FocusHeading>
          {t(
            booking.status === 'cancelled'
              ? 'Cancelled booking'
              : ended
                ? 'Ended'
                : booking.conference?.status === 'failed'
                  ? 'Time reserved; meeting link needs attention'
                  : booking.conference?.status === 'pending'
                    ? 'Time reserved; meeting link pending'
                    : 'You’re booked',
          )}
        </FocusHeading>
        <div className="host-identity">
          {!team && !event.schedulingType && (
            <HostAvatar name={hostName} image={event.host.image} />
          )}
          <p className="event-host">{hostText}</p>
        </div>
        <p className="lede">
          {booking.status === 'cancelled' ? (
            t('This booking was already cancelled.')
          ) : ended ? (
            t('This meeting has ended.')
          ) : (
            <UserContentMessage
              message="Your {event} with {host} is confirmed."
              values={{ event: event.title, host: hostName }}
              renderValues={{ host: hostText }}
            />
          )}
        </p>
        <DetailList
          items={[
            ['What', <bdi key="title">{event.title}</bdi>],
            ...((event.allowedDurationsMinutes?.length ?? 0) > 1
              ? ([
                  [
                    'Meeting length',
                    formatDuration(
                      Math.round((Date.parse(booking.end) - Date.parse(booking.start)) / 60_000),
                      language,
                    ),
                  ],
                ] as [string, string][])
              : []),
            [
              'When',
              <When
                key="when"
                start={booking.start}
                end={booking.end}
                timeZone={timeZone}
                locale={locale}
              />,
            ],
            [
              'Where',
              <LocationDetails
                key="where"
                location={booking.location}
                cancelled={booking.status === 'cancelled'}
              />,
            ],
          ]}
        />
        <ConferenceNotice
          key={booking.id}
          booking={booking}
          manageToken={bookingFrame ? null : manageToken}
          onChange={setBooking}
        />
        {booking.status === 'confirmed' &&
          (!booking.conference || booking.conference.status === 'ready') && (
            <AddToCalendar
              booking={booking}
              event={{
                id: booking.id,
                title,
                start: Date.parse(booking.start),
                end: Date.parse(booking.end),
                description: event.description ?? undefined,
                location: locationText(booking.location, ui, t(': ')),
              }}
            />
          )}
        <div className="confirmation-secondary stack">
          <DetailList
            items={[
              ['Host', hostDetail],
              ...(invitee
                ? ([
                    [
                      'You',
                      <BookingPerson key="booker" name={invitee.name} email={invitee.email} />,
                    ],
                  ] as const)
                : []),
              ...(guests.length
                ? ([
                    ['Guests', <UserContentList key="guests" values={guests.map((g) => g.name)} />],
                  ] as const)
                : []),
            ]}
          />
          {manageToken && (
            <ManageLink
              booking={booking}
              token={manageToken}
              intro={t('Use this link to reschedule or cancel.')}
            />
          )}
          {(canCancel || (!manageToken && replayed)) && (
            <div className="alert alert-info">
              {!manageToken && replayed && (
                <p>
                  {t(
                    canCancel
                      ? 'This booking was already made by an earlier attempt, so its link can’t be shown again.'
                      : 'This booking was already made by an earlier attempt, so its link to change or cancel can’t be shown again. Use the link in your confirmation email instead.',
                  )}
                </p>
              )}
              {canCancel && (
                <p>
                  {text(
                    manageToken
                      ? 'Accepting or declining the calendar invitation does not cancel the booking. To cancel, use “Cancel booking” here.'
                      : 'Accepting or declining the calendar invitation does not cancel the booking. To cancel, use the booking link in your Hourmere confirmation email.',
                  )}
                </p>
              )}
              {manageToken && (
                <Link
                  className="button button-small"
                  to={`/booking#token=${encodeURIComponent(manageToken)}&action=cancel`}
                  target={embedded || bookingFrame ? '_blank' : undefined}
                  rel={embedded || bookingFrame ? 'noopener noreferrer' : undefined}
                >
                  {t('Cancel booking')}
                </Link>
              )}
            </div>
          )}
          {booking.status === 'confirmed' &&
            (!booking.conference || booking.conference.status === 'ready') && <EmailDeliveryHint />}
        </div>
        {booking.status === 'confirmed' && confirmed.successRedirect && (
          <div className="confirmation-secondary stack">
            <p>
              {t('Keep your booking details and link before continuing to the host’s website.')}
            </p>
            <p>
              <a
                className="button button-primary"
                href={confirmed.successRedirect.url}
                aria-describedby={redirectDescription}
                target={
                  embedded
                    ? confirmed.successRedirect.allowEmbedParent && embedParentRedirectAllowed()
                      ? '_top'
                      : '_blank'
                    : bookingFrame
                      ? '_blank'
                      : undefined
                }
                rel="noopener noreferrer"
              >
                {t('Continue to {host}', { host: new URL(confirmed.successRedirect.url).host })}
              </a>
            </p>
            <p className="hint" id={redirectDescription}>
              {t(
                embedded
                  ? confirmed.successRedirect.allowEmbedParent && embedParentRedirectAllowed()
                    ? 'Opens the host’s website in the parent page.'
                    : 'Opens the host’s website in a new tab.'
                  : bookingFrame
                    ? 'Opens the host’s website in a new tab.'
                    : 'Opens the host’s website in this tab.',
              )}
            </p>
          </div>
        )}
        <CreateBookingLink />
      </div>
    </PublicLayout>
  )
}
