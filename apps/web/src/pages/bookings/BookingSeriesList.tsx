import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useAdminTimePreferences } from '../../admin-time-preferences.ts'
import { api, unwrap } from '../../api/client.ts'
import { EmptyState } from '../../components/EmptyState.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { zoned } from '../../format.ts'
import { useLoad, usePageTitle } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { bookingSeriesPath, PATHS } from '../../paths.ts'

export function BookingSeriesListPage() {
  const { t } = useI18n()
  const [cursors, setCursors] = useState<string[]>([])
  const heading = useRef<HTMLHeadingElement>(null)
  const after = cursors.at(-1)
  usePageTitle('Booking series')

  function moveTo(next: string[]) {
    setCursors(next)
    heading.current?.focus()
  }

  return (
    <>
      <p className="breadcrumb">
        <Link to={PATHS.bookings}>{t('Bookings')}</Link>
      </p>
      <PageHeader title={t('Booking series')} headingRef={heading} />
      <BookingSeriesPage
        key={after ?? ''}
        after={after}
        previous={cursors.length ? () => moveTo(cursors.slice(0, -1)) : undefined}
        next={(cursor) => moveTo([...cursors, cursor])}
      />
    </>
  )
}

function BookingSeriesPage({
  after,
  previous,
  next,
}: {
  after: string | undefined
  previous: (() => void) | undefined
  next: (cursor: string) => void
}) {
  const { t, formatLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const load = useCallback(
    (signal: AbortSignal) =>
      unwrap(
        api.GET('/api/v1/booking-series', {
          params: { query: after ? { after } : {} },
          cache: 'no-store',
          signal,
        }),
      ),
    [after],
  )
  const [state, reload] = useLoad(load)
  if (state.status === 'loading') return <PageSkeleton label="Loading booking series…" />

  const nextAfter = state.status === 'ready' ? state.data.nextAfter : null
  return (
    <>
      {state.status === 'error' ? (
        <div className="alert alert-error" role="alert">
          <p>{t('Could not load booking series.')}</p>
          <button type="button" className="button button-small" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      ) : state.data.data.length === 0 ? (
        <EmptyState title={t('No booking series in this space.')} />
      ) : (
        <ul
          className="row-list"
          // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
          role="list"
          aria-label={t('Booking series')}
        >
          {state.data.data.map((series) => {
            const format = zoned(series.timeZone, formatLocale, clock)
            return (
              <li className="row" key={series.seriesId}>
                <div className="row-body">
                  <div className="row-title">
                    <Link className="row-name" to={bookingSeriesPath(series.seriesId)}>
                      {t('Series created {date}', { date: format.dateTime(series.createdAt) })}
                    </Link>
                  </div>
                  <div className="row-meta">
                    <span>
                      {t('{count} occurrences ({zone})', {
                        count: series.count,
                        zone: format.timeZone.replaceAll('_', ' '),
                      })}
                    </span>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {(previous || nextAfter) && (
        <nav className="form-actions" aria-label={t('Booking series pages')}>
          <button className="button" type="button" onClick={previous} disabled={!previous}>
            {t('Previous page')}
          </button>
          <button
            className="button"
            type="button"
            onClick={() => nextAfter && next(nextAfter)}
            disabled={!nextAfter}
          >
            {t('Next page')}
          </button>
        </nav>
      )}
    </>
  )
}
