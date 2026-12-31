import { displayConferenceUrl } from '@hourmere/core/conference-url'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import './booking-series-detail.css'
import { useAdminTimePreferences } from '../../admin-time-preferences.ts'
import { api, type Schemas, unwrap } from '../../api/client.ts'
import { isOrganizationContextChanged } from '../../api/errors.ts'
import { isNotFound } from '../../api/resources.ts'
import { OrganizationContextConflict } from '../../components/OrganizationContextConflict.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { zoned } from '../../format.ts'
import { useLoad, useMounted, usePageTitle } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { bookingPath, PATHS } from '../../paths.ts'
import { useMe } from '../../session.tsx'
import { MissingRecord } from '../NotFound.tsx'
import {
  BookingSeriesCancellationDialog,
  BookingSeriesCancellationSummary,
} from './BookingSeriesCancellation.tsx'

type Series = Schemas['BookingSeriesDetail']
type Occurrence = Schemas['BookingSeriesOccurrence']

export default function BookingSeriesDetailPage() {
  const { id = '' } = useParams()
  const me = useMe()
  return <BookingSeriesDetail key={`${me.organization.id}:${id}`} id={id} />
}

function BookingSeriesDetail({ id }: { id: string }) {
  const { t } = useI18n()
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        return await unwrap(
          api.GET('/api/v1/booking-series/{id}', {
            params: { path: { id } },
            cache: 'no-store',
            signal,
          }),
        )
      } catch (err) {
        if (isNotFound(err, 'series_not_found')) return null
        throw err
      }
    },
    [id],
  )
  const [state, reload] = useLoad(load)
  usePageTitle('Booking series')
  if (state.status === 'loading') return <PageSkeleton label="Loading booking series…" />
  if (state.status === 'error') {
    return (
      <>
        <PageHeader title={t('Booking series')} />
        <p className="alert alert-error" role="alert">
          {t('Could not load the booking series.')}
        </p>
        <div className="form-actions">
          <button className="button" type="button" onClick={reload}>
            {t('Try again')}
          </button>
          <Link to={PATHS.bookings}>{t('Back to bookings')}</Link>
        </div>
      </>
    )
  }
  if (!state.data) {
    return (
      <MissingRecord
        title="Page not found"
        message="This series is unavailable in the current space."
        back={{ to: PATHS.bookings, label: 'Back to bookings' }}
      />
    )
  }
  return <SeriesView series={state.data} reload={reload} />
}

function SeriesView({ series, reload }: { series: Series; reload: () => void }) {
  const { t, formatLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const { organization } = useMe()
  const [selection, setSelection] = useState<{ fromOrdinal?: number; revision: string } | null>(
    null,
  )
  const [result, setResult] = useState<Schemas['BookingSeriesCancellation'] | null>(null)
  const [staleRevision, setStaleRevision] = useState<string | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const polls = useRef(0)
  const time = zoned(series.timeZone, formatLocale, clock)
  const now = Date.now()
  const lastUpcoming =
    series.occurrences.findLast(
      (member) => member.status === 'confirmed' && Date.parse(member.start) > now,
    )?.ordinal ?? 0
  const blocked = staleRevision === series.revision
  const confirming = selection !== null

  function refresh() {
    polls.current = 0
    setRefreshVersion((version) => version + 1)
    reload()
  }

  useEffect(() => {
    if (
      confirming ||
      polls.current >= 30 ||
      !series.occurrences.some((member) => member.linkState === 'pending')
    )
      return
    const timer = setTimeout(() => {
      polls.current++
      reload()
    }, 4000)
    return () => clearTimeout(timer)
  }, [series, reload, confirming])

  return (
    <div className="booking-series-detail">
      <p className="breadcrumb">
        <Link to={PATHS.bookingSeries}>{t('Booking series')}</Link>
      </p>
      <PageHeader
        title={t('Booking series')}
        lede={t('Series time zone: {zone}', { zone: time.timeZone })}
      >
        <button type="button" className="button" onClick={refresh}>
          {t('Refresh')}
        </button>
        {lastUpcoming > 0 && (
          <button
            type="button"
            className="button button-quiet-danger"
            disabled={blocked}
            onClick={() => setSelection({ revision: series.revision })}
          >
            {t('Cancel all upcoming')}
          </button>
        )}
      </PageHeader>
      {result && (
        <BookingSeriesCancellationSummary result={result} count={series.count} time={time} />
      )}
      {series.occurrences.map((member) => (
        <SeriesMember
          key={member.bookingId}
          member={member}
          count={series.count}
          time={time}
          expectedOrganizationId={organization.id}
          cancelFollowing={
            member.ordinal <= lastUpcoming
              ? () => setSelection({ fromOrdinal: member.ordinal, revision: series.revision })
              : undefined
          }
          cancelDisabled={blocked}
          refreshVersion={refreshVersion}
          refresh={refresh}
        />
      ))}
      {selection && (
        <BookingSeriesCancellationDialog
          seriesId={series.seriesId}
          organizationId={organization.id}
          attemptRevision={selection.revision}
          currentRevision={series.revision}
          fromOrdinal={selection.fromOrdinal}
          onClose={() => setSelection(null)}
          onStale={() => {
            setStaleRevision(selection.revision)
            refresh()
          }}
          onComplete={(receipt) => {
            setSelection(null)
            setResult(receipt)
            setStaleRevision(selection.revision)
            refresh()
          }}
        />
      )}
    </div>
  )
}

function SeriesMember({
  member,
  count,
  time,
  expectedOrganizationId,
  cancelFollowing,
  cancelDisabled,
  refreshVersion,
  refresh,
}: {
  member: Occurrence
  count: number
  time: ReturnType<typeof zoned>
  expectedOrganizationId: string
  cancelFollowing: (() => void) | undefined
  cancelDisabled: boolean
  refreshVersion: number
  refresh: () => void
}) {
  const { t } = useI18n()
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const occurrence = t('Occurrence {ordinal} of {count}', { ordinal: member.ordinal, count })
  return (
    <article className="panel" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>
        {occurrence}
      </h2>
      <p className="user-content">
        <bdi>{member.title}</bdi>
      </p>
      <p>{time.dateTimeRange(member.start, member.end)}</p>
      <p>
        <span className="badge">
          {t(member.status === 'cancelled' ? 'Cancelled' : 'Confirmed')}
        </span>
        {member.updatedSeparately && <span className="badge">{t('Updated separately')}</span>}
      </p>
      <div aria-live="polite">
        <MemberConference
          key={refreshVersion}
          member={member}
          expectedOrganizationId={expectedOrganizationId}
          refresh={() => {
            heading.current?.focus()
            refresh()
          }}
        />
      </div>
      <div className="form-actions">
        <Link className="button" to={bookingPath(member.bookingId)}>
          {t('View booking')}
        </Link>
        {cancelFollowing && (
          <button
            type="button"
            className="button button-quiet-danger"
            disabled={cancelDisabled}
            onClick={cancelFollowing}
          >
            {t('Cancel this and following')}
          </button>
        )}
      </div>
    </article>
  )
}

function MemberConference({
  member,
  expectedOrganizationId,
  refresh,
}: {
  member: Occurrence
  expectedOrganizationId: string
  refresh: () => void
}) {
  const { t } = useI18n()
  if (member.status !== 'confirmed') return null
  const { linkState, location } = member
  const provider = location?.kind
  if (linkState === 'ready') {
    const url = location && displayConferenceUrl(location.kind, location.url)
    return url ? (
      <p>
        <a href={url} target="_blank" rel="noreferrer noopener">
          {t('Join meeting')}
        </a>
      </p>
    ) : (
      <p>{t('Meeting link status unavailable')}</p>
    )
  }
  if (linkState === 'pending') return <p>{t('Meeting link pending')}</p>
  if (linkState === 'failed') {
    return provider !== 'microsoft_teams' && Date.parse(member.start) > Date.now() ? (
      <ConferenceRetry
        id={member.bookingId}
        expectedOrganizationId={expectedOrganizationId}
        refresh={refresh}
      />
    ) : (
      <p>{t('No automatic meeting link')}</p>
    )
  }
  if (
    linkState !== 'none' ||
    provider === 'microsoft_teams' ||
    provider === 'google_meet' ||
    provider === 'zoom'
  )
    return <p>{t('Meeting link status unavailable')}</p>
  return null
}

function ConferenceRetry({
  id,
  expectedOrganizationId,
  refresh,
}: {
  id: string
  expectedOrganizationId: string
  refresh: () => void
}) {
  const { t } = useI18n()
  const mounted = useMounted()
  const load = useCallback(
    (signal: AbortSignal) =>
      unwrap(
        api.GET('/api/v1/bookings/{id}', { params: { path: { id } }, cache: 'no-store', signal }),
      ),
    [id],
  )
  const [state] = useLoad(load)
  const [status, setStatus] = useState<'idle' | 'retrying' | 'error'>('idle')
  const [conflict, setConflict] = useState<unknown>(null)

  if (state.status !== 'ready' || state.data.status !== 'confirmed')
    return <p>{t('Meeting link status unavailable')}</p>
  const { conference, conferenceCanRetry } = state.data
  if (conference?.status === 'pending') return <p>{t('Meeting link pending')}</p>
  if (conference?.status !== 'failed') return <p>{t('Meeting link status unavailable')}</p>
  const canRetry =
    conferenceCanRetry === true &&
    !(conference.provider === 'zoom' && conference.errorCode === 'ambiguous_create')
  if (!canRetry) return <p>{t('No automatic meeting link')}</p>

  async function retry() {
    setStatus('retrying')
    try {
      await unwrap(
        api.POST('/api/v1/bookings/{id}/conference/retry', {
          headers: { 'X-Expected-Organization-Id': expectedOrganizationId },
          params: { path: { id } },
          body: {},
        }),
      )
      if (mounted.current) refresh()
    } catch (err) {
      if (mounted.current) {
        if (isOrganizationContextChanged(err)) setConflict(err)
        setStatus('error')
      }
    }
  }

  return (
    <>
      <p>{t('No automatic meeting link')}</p>
      <button
        type="button"
        className="button"
        onClick={retry}
        disabled={status === 'retrying' || conflict !== null}
      >
        {t(status === 'retrying' ? 'Requesting…' : 'Retry meeting link')}
      </button>
      {conflict !== null ? (
        <OrganizationContextConflict error={conflict} />
      ) : (
        status === 'error' && (
          <p className="alert alert-error" role="alert">
            {t('Could not request a safe retry. Check the booking status before trying again.')}
          </p>
        )
      )}
    </>
  )
}
