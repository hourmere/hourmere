import { useCallback, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, type Schemas, unwrap } from '../../api/client.ts'
import { isOrganizationContextChanged, RequestError } from '../../api/errors.ts'
import { loadProfile } from '../../api/resources.ts'
import { OrganizationContextConflict } from '../../components/OrganizationContextConflict.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import {
  departedHandoffHost,
  departureHandoffRunPath,
} from '../../components/team-members/DepartureHandoffRun.tsx'
import { UserContentMessage } from '../../components/UserContent.tsx'
import { useLoad, usePageTitle } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { PATHS } from '../../paths.ts'
import { useMe } from '../../session.tsx'
import { useTeamManagementAccess } from '../../team-management.tsx'
import { useCloseBookingPanel } from '../bookings/BookingPanel.tsx'
import { hostZone } from '../bookings/booking-format.ts'
import { type NoShowChange, withNoShowChange } from '../bookings/NoShowAttendees.tsx'
import { MissingRecord } from '../NotFound.tsx'
import { BookingHandoff } from './BookingHandoff.tsx'
import { BookingDetail } from './TeamBookings.tsx'

type Detail =
  | { kind: 'booking'; booking: Schemas['TeamAdminBookingDetail']; timeZone: string }
  | { kind: 'missing' }
  | { kind: 'conflict'; error: unknown }

/** The event and its invitee, as a host's own booking is headed. */
function TeamBookingTitle({ booking }: { booking: Schemas['TeamAdminBooking'] }) {
  const { t } = useI18n()
  const event = booking.eventType?.title
  const invitee = booking.attendees.find((attendee) => attendee.isBooker)
  if (event == null) return t('Deleted event type')
  if (!invitee) return <bdi>{event}</bdi>
  return <UserContentMessage message="{event} with {host}" values={{ event, host: invitee.name }} />
}

async function loadTeamBookingDetail(
  id: string,
  expectedOrganizationId: string,
  signal: AbortSignal,
): Promise<Detail> {
  try {
    const booking = await unwrap(
      api.GET('/api/v1/team/bookings/{id}', {
        params: {
          path: { id },
          header: { 'x-expected-organization-id': expectedOrganizationId },
        },
        signal,
      }),
    )
    const profile = await loadProfile(signal)
    return { kind: 'booking', booking, timeZone: hostZone(profile).timeZone }
  } catch (error) {
    if (isOrganizationContextChanged(error)) return { kind: 'conflict', error }
    if (error instanceof RequestError && [400, 403, 404].includes(error.status))
      return { kind: 'missing' }
    throw error
  }
}

/** Email deep links use only the current team's deliberately limited admin projection. */
export function TeamBookingDetailPage({
  id,
  embedded = false,
  onChanged,
  onClose,
  rowBooking,
  listConflict,
  onConflict,
  onRevoked,
  onRefresh,
  onCancelled,
  onNoShowChanged,
}: {
  id: string
  embedded?: boolean
  rowBooking?: Schemas['TeamAdminBooking']
  onChanged?: (booking: Schemas['TeamAdminBooking']) => void
  onClose?: () => void
  listConflict?: unknown
  onConflict?: (error: unknown) => void
  onRevoked?: () => void
  onRefresh?: () => void
  onCancelled?: (background?: boolean) => void
  onNoShowChanged?: (change: NoShowChange) => void
}) {
  const { t, ui } = useI18n()
  const me = useMe()
  const navigate = useNavigate()
  const closePanel = useCloseBookingPanel()
  const access = useTeamManagementAccess()
  const [expectedOrganizationId] = useState(me.organization.id)
  const [conflict, setConflict] = useState<unknown>(access.contextError)
  const [revoked, setRevoked] = useState(false)
  const [committedSourceId, setCommittedSourceId] = useState<string | null>(null)
  const load = useCallback(
    (signal: AbortSignal) => loadTeamBookingDetail(id, expectedOrganizationId, signal),
    [id, expectedOrganizationId],
  )
  const [state, reload] = useLoad(load)
  usePageTitle('Booking')
  function handleConflict(error: unknown) {
    setConflict(error)
    if (onConflict) onConflict(error)
    else access.reportContextChanged(error)
  }

  function handleRevoked() {
    setRevoked(true)
    if (onRevoked) onRevoked()
    else access.revoke()
  }

  if (revoked || (state.status === 'ready' && state.data.kind === 'missing'))
    return (
      <MissingRecord
        title={t('Booking not found')}
        message="This booking does not exist, or it is not one of yours."
        back={{ to: PATHS.bookings, label: 'Back to bookings' }}
        onBack={embedded ? closePanel : undefined}
      />
    )
  const detail = state.status === 'ready' && state.data.kind === 'booking' ? state.data : null
  let booking = detail && (rowBooking ?? detail.booking)
  if (booking && booking.id === committedSourceId && booking.status !== 'cancelled') {
    booking =
      detail?.booking.status === 'cancelled' ? detail.booking : { ...booking, status: 'cancelled' }
  }
  const currentConflict = listConflict ?? conflict
  return (
    <div className="team-bookings-page">
      {!embedded && (
        <p className="breadcrumb">
          <Link to={PATHS.teamBookings}>{t('Team bookings')}</Link>
        </p>
      )}
      <PageHeader title={booking ? <TeamBookingTitle booking={booking} /> : t('Booking')} />
      {state.status === 'loading' ? (
        <PageSkeleton label="Loading the booking…" />
      ) : state.status === 'error' ? (
        <div className="alert alert-error" role="alert">
          <p>
            {t('Could not load the booking.')} {ui(state.message)}
          </p>
          <button type="button" className="button button-small" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      ) : state.data.kind === 'conflict' ? (
        <OrganizationContextConflict error={state.data.error} />
      ) : detail && booking ? (
        <>
          <OrganizationContextConflict error={conflict} />
          <BookingDetail
            embedded={embedded}
            booking={booking}
            teamsLocation={detail.booking.location?.kind === 'microsoft_teams'}
            timeZone={detail.timeZone}
            expectedOrganizationId={expectedOrganizationId}
            conflict={currentConflict}
            onConflict={handleConflict}
            onRevoked={handleRevoked}
            handoff={
              detail.booking.departureHandoffEnabled && (
                <>
                  <BookingHandoff
                    key={booking.id}
                    bookingId={booking.id}
                    departingHost={
                      booking.status === 'confirmed' && detail.booking.hosts.length === 1
                        ? detail.booking.hosts[0]
                        : undefined
                    }
                    bookerAttendeeId={
                      detail.booking.attendees.find((attendee) => attendee.isBooker)?.id
                    }
                    timeZone={detail.timeZone}
                    expectedOrganizationId={expectedOrganizationId}
                    conflict={currentConflict}
                    onConflict={handleConflict}
                    onRevoked={handleRevoked}
                    onApplied={() => {
                      if (booking.status === 'cancelled') return
                      setCommittedSourceId(booking.id)
                      onChanged?.({ ...booking, status: 'cancelled' })
                      onRefresh?.()
                      reload()
                    }}
                  />
                  {!currentConflict && departedHandoffHost(detail.booking) && (
                    <p>
                      <Link to={departureHandoffRunPath(booking.id)}>
                        {t('Manage automatic handoff')}
                      </Link>
                    </p>
                  )}
                </>
              )
            }
            onRefresh={onRefresh ?? reload}
            onNoShowChanged={(change) => {
              if (onNoShowChanged) {
                onNoShowChanged(change)
                return
              }
              onChanged?.(withNoShowChange(booking, change))
            }}
            onCancelled={(background) => {
              if (onCancelled) {
                onCancelled(background)
                return
              }
              if (state.data.kind === 'booking')
                onChanged?.({ ...(rowBooking ?? state.data.booking), status: 'cancelled' })
              reload()
            }}
            onClose={onClose ?? (() => navigate(PATHS.teamBookings))}
          />
        </>
      ) : null}
    </div>
  )
}
