import { useId } from 'react'
import { Link } from 'react-router'
import { api, unwrap } from '../../api/client.ts'
import type { Booking } from '../../api/resources.ts'
import { useLoad } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { bookingSeriesPath, PATHS } from '../../paths.ts'

async function loadSeriesPresence(signal: AbortSignal) {
  const page = await unwrap(
    api.GET('/api/v1/booking-series', {
      params: { query: { limit: 1 } },
      cache: 'no-store',
      signal,
    }),
  )
  return page.data.length > 0
}

export function BookingSeriesEntry() {
  const { t } = useI18n()
  const [presence] = useLoad(loadSeriesPresence)
  return presence.status === 'ready' && presence.data ? (
    <Link className="button" to={PATHS.bookingSeries}>
      {t('Booking series')}
    </Link>
  ) : null
}

/** In a list, `nameId` names the record whose series this is. */
export function BookingSeriesLink({
  series,
  className,
  nameId,
}: {
  series: NonNullable<Booking['series']>
  className?: string
  nameId?: string
}) {
  const { t } = useI18n()
  const id = useId()
  return (
    <Link
      to={bookingSeriesPath(series.id)}
      {...(nameId && { id, 'aria-labelledby': `${id} ${nameId}` })}
      className={className}
    >
      {t('Occurrence {ordinal} of {count}', { ordinal: series.ordinal, count: series.count })}
    </Link>
  )
}
