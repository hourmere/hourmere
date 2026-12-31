import { type FormEvent, Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { useAdminTimePreferences } from '../../admin-time-preferences.ts'
import { isReadOnlyBooking } from '../../api/booking-policy.ts'
import { api, type Schemas, unwrap } from '../../api/client.ts'
import { errorMessage, isOrganizationContextChanged, RequestError } from '../../api/errors.ts'
import { type Booking, isNotFound, loadProfile } from '../../api/resources.ts'
import { BreakableText } from '../../components/BreakableText.tsx'
import {
  cancelledBookingPayment,
  useBookingPaymentItems,
} from '../../components/booking-payment.ts'
import { ConferenceNotice } from '../../components/ConferenceNotice.tsx'
import { DateTimePieces } from '../../components/DateTimePieces.tsx'
import { Field } from '../../components/forms.tsx'
import { OrganizationContextConflict } from '../../components/OrganizationContextConflict.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import {
  UserContentLines,
  UserContentList,
  UserContentMessage,
} from '../../components/UserContent.tsx'
import { useFlash } from '../../flash.ts'
import { zoned } from '../../format.ts'
import { useLoad, useMounted, usePageTitle } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { msg, type UiText } from '../../i18n/translate.ts'
import { BOOKING } from '../../limits.ts'
import { bookingPath, PATHS } from '../../paths.ts'
import { LocationDetails } from '../../public/BookingDetails.tsx'
import { useMe } from '../../session.tsx'
import { isMultiLineText } from '../../text.ts'
import { useUnsavedChanges } from '../../unsaved-changes.tsx'
import { MissingRecord } from '../NotFound.tsx'
import { TeamBookingDetailPage } from '../team-bookings/TeamBookingDetail.tsx'
import { BookingOrganization } from './BookingOrganization.tsx'
import {
  BookingListReturnLink,
  useBookingPanel,
  useBookingPanelTitle,
  useCloseBookingPanel,
} from './BookingPanel.tsx'
import { BookingSeriesLink } from './BookingSeriesLinks.tsx'
import { BookingAnswer, BookingTitle } from './BookingUserContent.tsx'
import {
  bookingTitle,
  bookingUpdate,
  describeLocation,
  hostZone,
  SOURCE_LABELS,
} from './booking-format.ts'
import { CalendarCopyNotice } from './CalendarCopyNotice.tsx'
import { GroupOccurrenceAttendees } from './GroupOccurrenceAttendees.tsx'
import { NoShowAttendees, withNoShowChange } from './NoShowAttendees.tsx'
import { RebookingLink } from './RebookingLink.tsx'
import { RequestReschedule } from './RequestReschedule.tsx'
import { RescheduleBooking } from './RescheduleBooking.tsx'

type Question = Schemas['Question']
type CalendarReply = NonNullable<Schemas['HostBooking']['attendees'][number]['calendarReply']>

const CALENDAR_REPLY_LABELS = {
  accepted: 'Accepted',
  declined: 'Declined',
  tentative: 'Tentative',
} as const satisfies Record<CalendarReply['status'], string>

interface Loaded {
  booking: Booking
  routing: Schemas['BookingRouting'] | undefined
  payment: Schemas['HostBooking']['payment']
  calendarReplies: ReadonlyMap<string, CalendarReply> | undefined
  /** The event type's questions, for labelling answers; [] if it is gone. */
  questions: Question[]
  timeZone: string
  fromProfile: boolean
}

export function BookingDetailPage({
  id: suppliedId,
  onChanged,
  rowBooking,
}: {
  id?: string
  onChanged?: (booking: Booking) => void
  rowBooking?: Booking
} = {}) {
  const { id = '' } = useParams()
  return (
    <BookingSpace
      key={suppliedId ?? id}
      id={suppliedId ?? id}
      onChanged={onChanged}
      rowBooking={rowBooking}
    />
  )
}

function BookingSpace({
  id,
  onChanged,
  rowBooking,
}: {
  id: string
  onChanged?: (booking: Booking) => void
  rowBooking?: Booking
}) {
  const me = useMe()
  const routeLocation = useLocation()
  const panel = useBookingPanel()
  const location = panel?.active ? panel.location : routeLocation
  const navigate = useNavigate()
  const currentLocation = useRef(location)
  currentLocation.current = location
  // History state survives the session's organization-keyed remount. A deliberate
  // space switch must not repeat this entry's automatic booking handoff.
  const [opening] = useState(() => {
    const saved = location.state?.bookingSpace
    return saved?.userId === me.user.id && saved?.id === id ? saved : null
  })
  const rememberSpace = useCallback(
    (organizationId: string, access: 'host' | 'team_admin') => {
      const current = currentLocation.current
      navigate(
        { pathname: current.pathname, search: current.search, hash: current.hash },
        {
          replace: true,
          state: {
            ...current.state,
            bookingSpace: { userId: me.user.id, id, organizationId, access },
          },
        },
      )
    },
    [navigate, me.user.id, id],
  )
  useEffect(() => {
    if (!opening) rememberSpace(me.organization.id, 'host')
  }, [opening, rememberSpace, me.organization.id])
  const saved = location.state?.bookingSpace
  if (
    saved?.userId === me.user.id &&
    saved?.id === id &&
    saved?.organizationId === me.organization.id &&
    saved?.access === 'team_admin'
  )
    return <TeamBookingDetailPage key={id} id={id} />
  // Starts over for another booking (e.g. the one it was rescheduled from).
  return (
    <BookingDetail
      key={id}
      id={id}
      resolveSpace={!opening && !panel?.active}
      rememberSpace={rememberSpace}
      onChanged={onChanged}
      rowBooking={rowBooking}
    />
  )
}

function BookingDetail({
  id,
  resolveSpace,
  rememberSpace,
  onChanged,
  rowBooking,
}: {
  rowBooking?: Booking
  id: string
  resolveSpace: boolean
  onChanged?: (booking: Booking) => void
  rememberSpace: (organizationId: string, access: 'host' | 'team_admin') => void
}) {
  const { t, ui } = useI18n()
  const me = useMe()
  const [expectedOrganizationId] = useState(me.organization.id)
  const panel = useBookingPanel()
  const closePanel = useCloseBookingPanel()

  const load = useCallback(
    async (signal: AbortSignal): Promise<Loaded | 'missing' | 'resolve'> => {
      const [detail, profile] = await Promise.all([
        unwrap(api.GET('/api/v1/bookings/{id}', { params: { path: { id } }, signal })).catch(
          (err: unknown) => {
            // A malformed id is a 400 invalid_request: as missing as an unknown one.
            if (
              isNotFound(err, 'booking_not_found') ||
              (err instanceof RequestError && err.status === 400)
            ) {
              return err instanceof RequestError && err.status === 400
                ? ('missing' as const)
                : ('resolve' as const)
            }
            throw err
          },
        ),
        loadProfile(signal),
      ])
      if (detail === 'missing' || detail === 'resolve') return detail
      // Keep the original snapshot separate from the booking updated by mutation and list responses.
      const { routing, payment, calendarRepliesEnabled, ...booking } = detail
      const calendarReplies = calendarRepliesEnabled ? new Map<string, CalendarReply>() : undefined
      if (calendarReplies) {
        for (const attendee of booking.attendees) {
          if (attendee.id && attendee.calendarReply) {
            calendarReplies.set(attendee.id, attendee.calendarReply)
          }
        }
      }
      let questions: Question[] = booking.questions ?? []
      if (booking.eventTypeId && !booking.questions) {
        // The event type may have been deleted since, or belong to another organization's
        // page: the answers are then shown under their ids.
        try {
          const { data } = await api.GET('/api/v1/event-types/{id}', {
            params: { path: { id: booking.eventTypeId } },
            signal,
          })
          questions = data?.questions ?? []
        } catch (err) {
          // Labels are a nicety; the booking itself loaded.
          if (signal.aborted) throw err
        }
      }
      return { booking, routing, payment, calendarReplies, questions, ...hostZone(profile) }
    },
    [id],
  )
  const [state, reload] = useLoad(load)
  usePageTitle('Booking')

  if (state.status === 'loading') return <PageSkeleton label="Loading the booking…" />
  if (state.status === 'error') {
    return (
      <>
        <PageHeader title={t('Booking')} />
        <div className="alert alert-error" role="alert">
          <p>
            {t('Could not load the booking.')} {ui(state.message)}
          </p>
          <button type="button" className="button button-small" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      </>
    )
  }
  if (state.data === 'resolve' && resolveSpace)
    return <BookingOrganization id={id} rememberSpace={rememberSpace} />
  if (state.data === 'missing' || state.data === 'resolve') {
    return (
      <MissingRecord
        title={t('Booking not found')}
        message="This booking does not exist, or it is not one of yours."
        back={{ to: PATHS.bookings, label: 'Back to bookings' }}
        onBack={panel?.active ? closePanel : undefined}
      />
    )
  }
  return (
    <BookingView
      {...state.data}
      expectedOrganizationId={expectedOrganizationId}
      onChanged={onChanged}
      rowBooking={rowBooking}
    />
  )
}

function BookingView({
  booking: initial,
  routing,
  payment: initialPayment,
  calendarReplies,
  questions,
  timeZone,
  fromProfile,
  expectedOrganizationId,
  onChanged,
  rowBooking,
}: Loaded & {
  expectedOrganizationId: string
  onChanged?: (booking: Booking) => void
  rowBooking?: Booking
}) {
  const { t, ui, formatLocale: displayLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const flash = useFlash()

  const viewMounted = useMounted()
  const [booking, setBooking] = useState(initial)
  const [payment, setPayment] = useState(initialPayment)
  const paymentItems = useBookingPaymentItems(payment)
  const previousRow = useRef(rowBooking)
  useEffect(() => {
    if (rowBooking && previousRow.current !== rowBooking)
      setBooking((current) => bookingUpdate(current, rowBooking))
    previousRow.current = rowBooking
  }, [rowBooking])
  useBookingPanelTitle(
    `${ui(bookingTitle(booking))} — ${zoned(timeZone, displayLocale, clock).dateTime(booking.start)}`,
  )
  function updateBooking(updated: Booking) {
    const next = bookingUpdate(booking, updated)
    if (viewMounted.current) setBooking(next)
    onChanged?.(next)
  }
  const [status, setStatus] = useState<UiText>(flash ?? '')
  const [cancelledHere, setCancelledHere] = useState(false)
  const statusRef = useRef<HTMLParagraphElement>(null)
  const guidanceId = useId()
  useEffect(() => {
    if (cancelledHere) statusRef.current?.focus()
  }, [cancelledHere])
  const format = zoned(timeZone, displayLocale, clock)
  const zoneName = format.timeZone.replaceAll('_', ' ')
  const browserZoneHint = t('Shown in this browser’s time zone. {0}.').split('{0}')
  const [invitee, ...guests] = [...booking.attendees].sort(
    (a, b) => Number(b.isBooker) - Number(a.isBooker),
  )
  const coHosts = booking.coHosts?.map(({ name }) => name.trim()) ?? []
  const location = describeLocation(booking.location)
  const readOnly = isReadOnlyBooking(booking)
  const paidManagementUnavailable = booking.paidManagementUnavailable === true
  const cancelled = booking.status === 'cancelled'
  const rescheduled = cancelled && Boolean(booking.rescheduledToId)
  const started = new Date(booking.start).getTime() <= Date.now()

  function attendeeCalendarReply(attendeeId: string | undefined) {
    if (!calendarReplies || cancelled) return null
    const reply = attendeeId ? calendarReplies.get(attendeeId) : undefined
    const time = reply && format.dateTime(reply.repliedAt)
    return (
      <>
        <br />
        <span className="muted">
          {reply && time ? (
            <UserContentMessage
              message="Calendar reply: {status} ({time})"
              values={{ time }}
              otherValues={{ status: t(CALENDAR_REPLY_LABELS[reply.status]) }}
              renderValues={{
                time: (
                  <time className="nowrap" dateTime={reply.repliedAt}>
                    {time}
                  </time>
                ),
              }}
            />
          ) : (
            t('Calendar reply: no response recorded')
          )}
        </span>
      </>
    )
  }

  // Answers in the order of the questions, then any the event type no longer asks.
  const labels = new Map(questions.map((q) => [q.id, q.label]))
  const answerIds = [
    ...questions.map((q) => q.id).filter((qid) => Object.hasOwn(booking.responses, qid)),
    ...Object.keys(booking.responses).filter((qid) => !labels.has(qid)),
  ]

  return (
    <>
      <p className="breadcrumb">
        <BookingListReturnLink to={PATHS.bookings}>{t('Bookings')}</BookingListReturnLink>
      </p>
      <PageHeader
        title={
          <>
            <BookingTitle booking={booking} />
            {readOnly && <span className="badge heading-badge">{t('Imported')}</span>}
            {cancelled && (
              <span className={`badge heading-badge${rescheduled ? '' : ' badge-danger'}`}>
                {rescheduled ? t('Rescheduled') : t('Cancelled')}
              </span>
            )}
          </>
        }
        lede={
          !cancelledHere &&
          t(
            readOnly
              ? 'This imported booking is read-only and managed in the original system.'
              : 'Review meeting details and manage this booking.',
          )
        }
      />
      {booking.series && (
        <p>
          <BookingSeriesLink series={booking.series} />
        </p>
      )}
      <p
        className="flash"
        role="status"
        tabIndex={-1}
        ref={statusRef}
        aria-describedby={cancelledHere ? guidanceId : undefined}
      >
        {cancelledHere ? t('The booking is cancelled.') : ui(status)}
      </p>
      {cancelledHere && (
        <>
          <p id={guidanceId}>
            {t(
              initial.isGroupSeat
                ? 'This seat is free again. The invitee won’t be moved automatically and needs to book again.'
                : 'This time is free again. The invitee won’t be moved automatically and needs to book again.',
            )}
          </p>
          {booking.eventTypeId && <RebookingLink eventTypeId={booking.eventTypeId} />}
        </>
      )}

      <section className="panel user-content" aria-labelledby="when-heading">
        <h2 id="when-heading">{t('When')}</h2>
        <p className="when">
          <time dateTime={booking.start}>{format.longDate(booking.start)}</time>
          <br />
          {format.timeRange(booking.start, booking.end)}
          <span className="muted">{t(' ({detail})', { detail: zoneName })}</span>
        </p>
        {!fromProfile && (
          <p className="hint">
            {browserZoneHint[0]}
            <Link to={PATHS.settings}>{t('Set your time zone')}</Link>
            {browserZoneHint[1]}
          </p>
        )}
        <dl className="details">
          <dt>{t('Location')}</dt>
          <dd>
            {booking.location?.kind === 'microsoft_teams' ? (
              <LocationDetails location={booking.location} cancelled={cancelled} />
            ) : location ? (
              <>
                {ui(location.label)}
                {location.detail && (
                  <>
                    {t(': ')}
                    {location.href ? (
                      <a href={location.href} target="_blank" rel="noreferrer">
                        <bdi dir="ltr">
                          <BreakableText>{location.detail}</BreakableText>
                        </bdi>
                      </a>
                    ) : (
                      <bdi>{location.detail}</bdi>
                    )}
                  </>
                )}
              </>
            ) : (
              <span className="muted">{t('Not set')}</span>
            )}
          </dd>
          <dt>{t('Booked')}</dt>
          <dd>
            {format.dateTime(booking.createdAt)}
            {t(', through {0}', { '0': ui(SOURCE_LABELS[booking.source] ?? 'Unknown') })}
          </dd>
          {paymentItems.map(([label, value]) => (
            <Fragment key={label}>
              <dt>{ui(label)}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
          {payment?.stripeDashboardUrl && (
            <>
              <dt>Stripe</dt>
              <dd>
                <a href={payment.stripeDashboardUrl} target="_blank" rel="noreferrer">
                  {t('Open payment in Stripe')}
                </a>
              </dd>
            </>
          )}
          {booking.rescheduledFromId && (
            <>
              <dt>{t('Rescheduled')}</dt>
              <dd>
                {t('From')}{' '}
                <Link to={bookingPath(booking.rescheduledFromId)}>{t('an earlier booking')}</Link>
              </dd>
            </>
          )}
          {cancelled && (
            <>
              <dt>{rescheduled ? t('Rescheduled') : t('Cancelled')}</dt>
              <dd>
                {booking.cancelledAt ? (
                  <DateTimePieces
                    dateTime={booking.cancelledAt}
                    pieces={[format.dateTime(booking.cancelledAt)]}
                  />
                ) : (
                  t('Yes')
                )}
                {rescheduled && booking.rescheduledToId && (
                  <>
                    <br />
                    <Link to={bookingPath(booking.rescheduledToId)}>
                      {t('View rescheduled booking')}
                    </Link>
                  </>
                )}
                {booking.cancelReason && (
                  <>
                    <br />
                    <span className="multiline">
                      {t('Reason')}
                      {t(': ')}
                      <UserContentLines text={booking.cancelReason} />
                    </span>
                  </>
                )}
              </dd>
            </>
          )}
        </dl>
      </section>

      {!readOnly && !cancelled && !started && paidManagementUnavailable && (
        <p className="hint">
          {t(
            'Changes are unavailable for this paid booking. Contact your instance operator about cancellation or refunds.',
          )}
        </p>
      )}

      {!readOnly && !cancelled && !started && !paidManagementUnavailable && (
        <RescheduleBooking
          booking={booking}
          timeZone={timeZone}
          onRescheduled={(replacement) =>
            updateBooking({ ...booking, status: 'cancelled', rescheduledToId: replacement.id })
          }
          expectedOrganizationId={expectedOrganizationId}
        />
      )}

      {!readOnly &&
        booking.status === 'confirmed' &&
        !started &&
        !paidManagementUnavailable &&
        (booking.isGroupSeat ? (
          <p className="hint">{t('Group-seat bookings do not support reschedule requests.')}</p>
        ) : (
          <RequestReschedule
            booking={booking}
            expectedOrganizationId={expectedOrganizationId}
            onChange={updateBooking}
          />
        ))}

      {!readOnly && !cancelled && !started && !paidManagementUnavailable && (
        <CancelBooking
          booking={booking}
          expectedOrganizationId={expectedOrganizationId}
          onCancelled={(updated) => {
            updateBooking(updated)
            if (!viewMounted.current) return
            setPayment((current) => current && cancelledBookingPayment(current))
            setCancelledHere(true)
          }}
          onAlreadyCancelled={(message) => {
            setStatus(message)
            statusRef.current?.focus()
          }}
        />
      )}

      {booking.groupSlotId && (
        <GroupOccurrenceAttendees
          key={`${booking.groupSlotId}:${booking.status}`}
          occurrenceId={booking.groupSlotId}
          questions={questions}
          expectedOrganizationId={expectedOrganizationId}
          onCancelled={() => updateBooking({ ...booking, status: 'cancelled' })}
        />
      )}
      <NoShowAttendees
        booking={booking}
        expectedOrganizationId={expectedOrganizationId}
        onChanged={(change) => updateBooking(withNoShowChange(booking, change))}
      />

      <ConferenceNotice
        key={booking.id}
        booking={booking}
        host
        expectedOrganizationId={expectedOrganizationId}
        renderConflict={(error) => <OrganizationContextConflict error={error} />}
        onChange={updateBooking}
      />
      <CalendarCopyNotice
        key={`copy:${booking.id}`}
        booking={booking}
        expectedOrganizationId={expectedOrganizationId}
        onChange={updateBooking}
      />
      <section className="panel user-content" aria-labelledby="people-heading">
        <h2 id="people-heading">{t('People')}</h2>
        <dl className="details">
          {coHosts.length > 0 && (
            <>
              <dt>{t('Co-hosts')}</dt>
              <dd>
                <UserContentList
                  values={coHosts.map((name) => name || t('Host'))}
                  formatLocale={displayLocale}
                  renderValue={(value, index) => (coHosts[index] ? <bdi>{value}</bdi> : value)}
                />
              </dd>
            </>
          )}
          <dt>{t('Invitee')}</dt>
          <dd>
            {invitee ? (
              <>
                <bdi>{invitee.name}</bdi>
                <br />
                <a href={`mailto:${invitee.email}`}>
                  <bdi dir="ltr">
                    <BreakableText>{invitee.email}</BreakableText>
                  </bdi>
                </a>
                <br />
                <span className="muted">
                  {t('Time zone: {zone}', { zone: invitee.timeZone.replaceAll('_', ' ') })}
                  {invitee.timeZone !== format.timeZone &&
                    t(' ({time} there)', {
                      time: zoned(invitee.timeZone, displayLocale, clock).dateTimeRange(
                        booking.start,
                        booking.end,
                      ),
                    })}
                </span>
                {attendeeCalendarReply(invitee.id)}
              </>
            ) : (
              <span className="muted">{t('Unknown')}</span>
            )}
          </dd>
          <dt>{t('Guests')}</dt>
          <dd>
            {guests.length === 0 ? (
              <span className="muted">{t('None')}</span>
            ) : (
              <ul className="plain-list">
                {guests.map((g) => (
                  <li key={g.id ?? g.email}>
                    <bdi>{g.name}</bdi>
                    <span className="muted">
                      <UserContentMessage
                        message=" ({detail})"
                        values={{ detail: g.email }}
                        renderValues={{ detail: <bdi dir="ltr">{g.email}</bdi> }}
                      />
                    </span>
                    {attendeeCalendarReply(g.id)}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </dl>
      </section>

      {routing && <RoutingAnswers routing={routing} />}
      <section className="panel" aria-labelledby="answers-heading">
        <h2 id="answers-heading">{t(routing ? 'Final booking answers' : 'Answers')}</h2>
        {answerIds.length === 0 ? (
          <p className="muted">{t('No answers to extra questions.')}</p>
        ) : (
          <dl className="details details-stacked">
            {answerIds.map((qid) => (
              <div key={qid} className="detail-pair">
                <dt>{labels.has(qid) ? <bdi>{labels.get(qid)}</bdi> : qid}</dt>
                <dd className="multiline">
                  <BookingAnswer
                    value={booking.responses[qid]}
                    fallback={<span className="muted">{t('No answer')}</span>}
                  />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </>
  )
}

function RoutingAnswers({ routing }: { routing: Schemas['BookingRouting'] }) {
  const { t } = useI18n()
  const answers = routing.questions.flatMap((question) => {
    if (!Object.hasOwn(routing.answers, question.id)) return []
    const value = routing.answers[question.id]
    const answer =
      question.type === 'select'
        ? (question.options.find((option) => option.id === value)?.label ?? value)
        : value
    return [{ id: question.id, label: question.label, answer }]
  })
  return (
    <section className="panel user-content" aria-labelledby="routing-answers-heading">
      <h2 id="routing-answers-heading">{t('Original routing answers')}</h2>
      {answers.length === 0 ? (
        <p className="muted">{t('No routing answers were submitted.')}</p>
      ) : (
        <dl className="details details-stacked">
          {answers.map(({ id, label, answer }) => (
            <div key={id} className="detail-pair">
              <dt dir="auto">{label}</dt>
              <dd className="multiline">
                <UserContentLines text={answer ?? ''} />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

/** The host cancels, with an optional reason the invitee is told. */
function CancelBooking({
  booking,
  expectedOrganizationId,
  onCancelled,
  onAlreadyCancelled,
}: {
  booking: Booking
  expectedOrganizationId: string
  onCancelled: (booking: Booking) => void
  onAlreadyCancelled: (message: string) => void
}) {
  const { t, ui } = useI18n()
  const mounted = useMounted()

  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<UiText | undefined>()
  const [error, setError] = useState<UiText | null>(null)
  const [conflict, setConflict] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const openButton = useRef<HTMLButtonElement>(null)
  const formId = useId()
  useUnsavedChanges(open && reason.trim() !== '')

  function close() {
    setOpen(false)
    setReason('')
    setReasonError(undefined)
    setError(null)
    setConflict(null)
    // Back to the button that opened the form.
    setTimeout(() => openButton.current?.focus())
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || conflict) return
    setError(null)
    const text = reason.trim()
    if (text.length > BOOKING.cancelReasonMaxLength) {
      setReasonError(
        msg('Use at most {0} characters (now {1}).', {
          '0': BOOKING.cancelReasonMaxLength,
          '1': text.length,
        }),
      )
      document.getElementById('cancel-reason')?.focus()
      return
    }
    if (!isMultiLineText(text)) {
      setReasonError('Remove special control characters (tabs and line breaks are fine).')
      document.getElementById('cancel-reason')?.focus()
      return
    }
    setReasonError(undefined)
    setBusy(true)
    try {
      const updated = await unwrap(
        api.POST('/api/v1/bookings/{id}/cancel', {
          headers: { 'X-Expected-Organization-Id': expectedOrganizationId },
          params: { path: { id: booking.id } },
          body: text ? { reason: text } : {},
        }),
      )
      // The underlying list remains mounted when this detail has been closed or stepped.
      onCancelled(updated)
      if (!mounted.current) return
      setReason('')
      return
    } catch (err) {
      if (!mounted.current) return
      if (isOrganizationContextChanged(err)) {
        setConflict(err)
      } else if (err instanceof RequestError && err.code === 'invalid_reason') {
        setReasonError(
          'Use at most 1000 characters, without control characters other than tabs and line breaks.',
        )
        document.getElementById('cancel-reason')?.focus()
      } else if (err instanceof RequestError && err.code === 'booking_cancelled') {
        setReason('')
        onAlreadyCancelled('This booking was already cancelled. Reload to see the details.')
      } else if (err instanceof RequestError && err.code === 'booking_in_past') {
        setError('This booking has already started, so it can no longer be cancelled.')
      } else {
        setError(msg('Could not cancel the booking. {0}', { '0': errorMessage(err) }))
      }
    }
    if (mounted.current) setBusy(false)
  }

  return (
    <section className="panel panel-danger" aria-labelledby="cancel-heading">
      <h2 id="cancel-heading">
        {t(booking.isGroupSeat ? 'Cancel this seat' : 'Cancel this booking')}
      </h2>
      {!open ? (
        <>
          <p>
            {t(
              booking.isGroupSeat
                ? 'Only this invitee’s seat is cancelled. Other attendees keep their bookings.'
                : 'The time becomes free again. The invitee can see that it is cancelled, and why if you give a reason, with their booking.',
            )}
          </p>
          <button
            ref={openButton}
            type="button"
            className="button button-quiet-danger"
            onClick={() => {
              setOpen(true)
              setTimeout(() => document.getElementById('cancel-reason')?.focus())
            }}
            aria-controls={formId}
            aria-expanded={false}
          >
            {t('Cancel booking…')}
          </button>
        </>
      ) : (
        <form id={formId} onSubmit={submit} noValidate className="stack">
          <Field
            id="cancel-reason"
            label={t('Reason')}
            optional
            error={reasonError}
            hint={
              <>
                {t('The invitee can see it. Up to {0} characters.', {
                  '0': BOOKING.cancelReasonMaxLength,
                })}
                <br />
                {t(
                  booking.isGroupSeat
                    ? 'Only changing the time? Reschedule above.'
                    : 'Only changing the time? Reschedule above or ask the invitee to choose a new time.',
                )}
              </>
            }
          >
            {(props) => (
              <textarea
                {...props}
                dir="auto"
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
          </Field>
          {error && (
            <p className="alert alert-error" role="alert">
              {ui(error)}
            </p>
          )}
          {conflict !== null && <OrganizationContextConflict error={conflict} />}
          <div className="form-actions">
            <button type="submit" className="button button-danger" disabled={busy || !!conflict}>
              {busy ? t('Cancelling…') : t('Cancel booking')}
            </button>
            <button type="button" className="button button-quiet" onClick={close} disabled={busy}>
              {t('Keep booking')}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
