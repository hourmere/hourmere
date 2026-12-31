import { type ReactNode, useId } from 'react'
import { isReadOnlyBooking } from '../../api/booking-policy.ts'
import { RowFact } from '../../components/RowFact.tsx'
import { UserContentList } from '../../components/UserContent.tsx'
import type { zoned } from '../../format.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { type NoShowRowProps, useNoShowRow } from './NoShowAttendees.tsx'

type RowBooking = NoShowRowProps['booking'] & { end: string }

/** What makes the invitee's name open the booking: spread onto the page's own link or button. */
export interface BookingRowName {
  id: string
  className: string
  'aria-labelledby': string
  'aria-describedby': string
  'data-booking': string
  children: ReactNode
}

/** Status words are quiet unless the booking was called off. */
const STATUS_CLASS: Partial<Record<MessageKey, string>> = {
  Confirmed: 'badge badge-success',
  Cancelled: 'badge badge-danger',
}

/** One booking in the host's list or the team's list. Host-only: it can mark no-shows. */
export function BookingRow({
  booking,
  event,
  hosts,
  status,
  format,
  select,
  tags,
  note,
  renderName,
  ...noShow
}: {
  booking: RowBooking
  /** What was booked, without the invitee's name. */
  event: ReactNode
  /** The team list names the hosts; a host's own list has no need to. */
  hosts?: readonly { name: string }[]
  status: MessageKey
  format: ReturnType<typeof zoned>
  /** A checkbox before the row, or the room for one that other rows have. */
  select?: ReactNode
  /** Tags that link elsewhere; `nameId` completes their accessible name. */
  tags?: (nameId: string) => ReactNode
  note?: (nameId: string) => ReactNode
  renderName: (name: BookingRowName) => ReactNode
} & Omit<NoShowRowProps, 'booking'>) {
  const { t } = useI18n()
  const id = useId()
  const nameId = `${id}-name`
  const marks = useNoShowRow({ booking, ...noShow })
  const invitee = booking.attendees.find((person) => person.isBooker) ?? booking.attendees[0]
  const guests = booking.attendees.length - 1

  return (
    <li className="row row-stack booking-row">
      {select}
      <div className="row-body">
        <div className="row-title">
          {renderName({
            id: nameId,
            className: 'row-name user-content',
            // The same person can book twice, so the name says which meeting it opens.
            'aria-labelledby': `${nameId} ${id}-event`,
            'aria-describedby': `${id}-when`,
            'data-booking': booking.id,
            children: invitee ? <bdi>{invitee.name}</bdi> : t('Unknown'),
          })}
          {guests > 0 && (
            <span className="booking-guests">
              + {guests} {guests === 1 ? t('guest') : t('guests')}
            </span>
          )}
          <span className={STATUS_CLASS[status] ?? 'badge'}>{t(status)}</span>
          {isReadOnlyBooking(booking) && <span className="badge">{t('Imported')}</span>}
          {marks.tag}
          {tags?.(nameId)}
        </div>
        <div className="row-meta row-meta-wrap">
          <time id={`${id}-when`} dateTime={booking.start} className="date-time">
            <span>{format.date(booking.start)}</span>{' '}
            <span>{format.timeRange(booking.start, booking.end)}</span>
          </time>
          <span id={`${id}-event`} className="booking-event">
            {event}
          </span>
          {hosts && (
            <RowFact label={t('Hosts')} showLabel={hosts.length === 0} className="booking-hosts">
              {hosts.length ? (
                <UserContentList values={hosts.map((host) => host.name)} />
              ) : (
                t('None')
              )}
            </RowFact>
          )}
          {invitee && (
            <span className={hosts ? 'booking-email row-spare' : 'booking-email'}>
              <bdi dir="ltr">{invitee.email}</bdi>
            </span>
          )}
        </div>
        {note?.(nameId)}
      </div>
      {marks.action && <div className="row-actions">{marks.action}</div>}
      {marks.details && <div className="row-more">{marks.details}</div>}
    </li>
  )
}
