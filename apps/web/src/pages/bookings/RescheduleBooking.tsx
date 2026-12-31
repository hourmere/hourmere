import { useCallback, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useAdminTimePreferences } from '../../admin-time-preferences.ts'
import { api, type Schemas, unwrap } from '../../api/client.ts'
import { errorMessage, isOrganizationContextChanged, RequestError } from '../../api/errors.ts'
import { DateTimeRange } from '../../components/DateTimePieces.tsx'
import { OrganizationContextConflict } from '../../components/OrganizationContextConflict.tsx'
import { flash } from '../../flash.ts'
import { zoned } from '../../format.ts'
import { useMounted } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { msg, type UiText } from '../../i18n/translate.ts'
import { RULES } from '../../limits.ts'
import { bookingPath, PATHS } from '../../paths.ts'
import type { Slot, SlotLoader } from '../../public/api.ts'
import { SlotPicker, type SlotPickerPosition } from '../../public/SlotPicker.tsx'
import { useUnsavedChanges } from '../../unsaved-changes.tsx'
import { BookingListReturnLink, useBookingPanel } from './BookingPanel.tsx'

/** Hosts use their session, never the invitee's management capability. */
export function RescheduleBooking({
  booking,
  timeZone: initialTimeZone,
  expectedOrganizationId,
  onRescheduled,
}: {
  booking: Schemas['Booking']
  timeZone: string
  expectedOrganizationId: string
  onRescheduled?: (booking: Schemas['Booking']) => void
}) {
  const { t, ui, locale, formatLocale } = useI18n()
  const timePreferences = useAdminTimePreferences()
  const navigate = useNavigate()
  const panel = useBookingPanel()
  const mounted = useMounted()
  const [open, setOpen] = useState(false)
  const [timeZone, setTimeZone] = useState(initialTimeZone)
  const [now, setNow] = useState(Date.now)
  const [slot, setSlot] = useState<Slot | null>(null)
  const [pickerPosition, setPickerPosition] = useState<SlotPickerPosition | null>(null)
  const [error, setError] = useState<UiText | null>(null)
  const [conflict, setConflict] = useState<unknown>(null)
  const [blocked, setBlocked] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const openButton = useRef<HTMLButtonElement>(null)
  const format = zoned(timeZone, formatLocale, timePreferences.clock)
  useUnsavedChanges(open && slot !== null && !blocked)
  const loadSlots: SlotLoader = useCallback(
    async (start, end, signal) => {
      const result = await unwrap(
        api.GET('/api/v1/bookings/{id}/slots', {
          params: { path: { id: booking.id }, query: { start, end } },
          signal,
        }),
      )
      return result.data
    },
    [booking.id],
  )

  async function move() {
    // Rescheduling is not idempotent. Only a deliberate confirmation may send one request.
    if (!slot || inFlight.current || blocked || conflict) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await unwrap(
        api.POST('/api/v1/bookings/{id}/reschedule', {
          headers: { 'X-Expected-Organization-Id': expectedOrganizationId },
          params: { path: { id: booking.id } },
          body: { start: slot.start },
        }),
      )
      onRescheduled?.(result.booking)
      if (!mounted.current) return
      if (panel?.active) {
        panel.step(result.booking.id)
        return
      }
      navigate(bookingPath(result.booking.id), {
        state: flash(msg('The booking is moved to the new time.')),
      })
    } catch (err) {
      if (!mounted.current) return
      if (isOrganizationContextChanged(err)) {
        setConflict(err)
      } else if (
        err instanceof RequestError &&
        ['slot_taken', 'slot_unavailable'].includes(err.code ?? '')
      ) {
        setSlot(null)
        setNow(Date.now())
        setError(errorMessage(err))
      } else if (!(err instanceof RequestError) || err.status >= 500) {
        // The server may have committed before its answer was lost. Never offer a replay.
        setBlocked(true)
        setError(
          'The response was lost. The booking may have moved. Check your bookings before trying again.',
        )
      } else {
        setError(errorMessage(err))
        if (
          [
            'booking_cancelled',
            'booking_in_past',
            'booking_not_found',
            'event_type_unavailable',
            'booking_hosts_unavailable',
          ].includes(err.code ?? '')
        ) {
          setBlocked(true)
        }
      }
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <section className="panel" aria-labelledby="reschedule-heading">
      <h2 id="reschedule-heading">{t('Reschedule this booking')}</h2>
      {!open ? (
        <>
          <p>{t('Choose a new time. The invitee and hosts will be notified.')}</p>
          <button
            type="button"
            className="button"
            ref={openButton}
            onClick={() => {
              setNow(Date.now())
              setOpen(true)
            }}
            aria-expanded={false}
          >
            {t('Reschedule')}
          </button>
        </>
      ) : (
        <div className="stack">
          {error && (
            <p className="alert alert-error" role="alert">
              {ui(error)}
            </p>
          )}
          {conflict !== null && <OrganizationContextConflict error={conflict} />}
          {blocked ? (
            <p>
              <BookingListReturnLink to={PATHS.bookings}>
                {t('Back to bookings')}
              </BookingListReturnLink>
            </p>
          ) : slot ? (
            <>
              <dl className="details">
                <dt>{t('From')}</dt>
                <dd>
                  <DateTimeRange start={booking.start} end={booking.end} format={format} />
                </dd>
                <dt>{t('To')}</dt>
                <dd>
                  <DateTimeRange start={slot.start} end={slot.end} format={format} />
                </dd>
                <dt>{t('Time zone')}</dt>
                <dd>{timeZone.replaceAll('_', ' ')}</dd>
              </dl>
              <div className="form-actions">
                <button
                  type="button"
                  className="button button-primary"
                  disabled={busy || !!conflict}
                  onClick={move}
                >
                  {busy ? t('Moving…') : t('Confirm new time')}
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    setNow(Date.now())
                    setSlot(null)
                  }}
                >
                  {t('Pick another time')}
                </button>
              </div>
            </>
          ) : (
            <SlotPicker
              load={loadSlots}
              // Event rules can change after booking. Use the legal maximum so a longer
              // current duration cannot fall outside a month request or a split overlap.
              durationMinutes={RULES.durationMinutes.max}
              timeZone={timeZone}
              onTimeZoneChange={setTimeZone}
              locale={formatLocale ?? locale}
              timePreferences={timePreferences}
              now={now}
              excludeStart={booking.start}
              selected={null}
              initialPosition={pickerPosition}
              onPositionChange={setPickerPosition}
              onSelect={(value) => {
                setError(null)
                setSlot(value)
              }}
              version={0}
              title="Pick a new time"
              focusTitle
            />
          )}
          {!blocked && (
            <button
              type="button"
              className="button button-quiet"
              disabled={busy}
              onClick={() => {
                setOpen(false)
                setSlot(null)
                setError(null)
                setTimeout(() => openButton.current?.focus())
              }}
            >
              {t('Keep booking')}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
