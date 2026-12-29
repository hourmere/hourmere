import { useId } from 'react'
import { isReadOnlyBooking } from '../api/booking-policy.ts'
import { CopyButton } from '../components/CopyButton.tsx'
import { useI18n } from '../i18n/runtime.tsx'
import { useBookingFrame } from './embed-context.ts'
import { type CalendarEvent, googleCalendarUrl, icsDataUrl, outlookCalendarUrl } from './ics.ts'

/** Download an .ics file, or open the event in Google Calendar or Outlook. Nothing secret in any. */
export function AddToCalendar({
  event,
  booking,
}: {
  event: CalendarEvent
  booking?: { source?: string; managementPolicy?: string }
}) {
  const { t } = useI18n()

  const headingId = useId()
  if (booking && isReadOnlyBooking(booking)) return null
  return (
    <section className="add-to-calendar" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('Add to your calendar')}</h2>
      <ul className="calendar-links">
        <li>
          <a className="button button-small" href={icsDataUrl(event)} download="booking.ics">
            {t('Download .ics file')}
          </a>
        </li>
        <li>
          <a
            className="button button-small"
            href={googleCalendarUrl(event)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('Google Calendar')}
          </a>
        </li>
        <li>
          <a
            className="button button-small"
            href={outlookCalendarUrl(event)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('Outlook')}
          </a>
        </li>
      </ul>
    </section>
  )
}

/**
 * The invitee's manage link, shown once: the token exists only in this page's memory (the
 * API returns it once and stores only its hash), never in the address bar or in storage.
 */
export function ManageLink({
  token,
  intro,
  booking,
}: {
  token: string
  intro: string
  booking?: { source?: string; managementPolicy?: string }
}) {
  const { t, ui, locale } = useI18n()
  const bookingFrame = useBookingFrame()

  const headingId = useId()
  const inputId = useId()
  if (booking && isReadOnlyBooking(booking)) return null
  const url = `${window.location.origin}/booking#token=${encodeURIComponent(token)}`
  return (
    <section className="panel manage-link" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('Save your link to change or cancel')}</h2>
      <p>
        {ui(intro)}
        {locale === 'zh-CN' ? '' : ' '}
        {t(
          'It is shown only this once on this page, and anyone who has it can change your booking, so keep it private.',
        )}
      </p>
      <label htmlFor={inputId} className="visually-hidden">
        {t('Your link to change or cancel this booking')}
      </label>
      <div className="secret">
        <input id={inputId} readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
        <CopyButton text={url} label={t('Copy link')} />
      </div>
      {bookingFrame && (
        <a className="button button-small" href={url} target="_blank" rel="noopener noreferrer">
          {t('Manage booking')}
        </a>
      )}
    </section>
  )
}
