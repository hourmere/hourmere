import { type FormEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { api, type Schemas, unwrap } from '../../api/client.ts'
import { errorMessage, isOrganizationContextChanged, RequestError } from '../../api/errors.ts'
import { Field } from '../../components/forms.tsx'
import { OrganizationContextConflict } from '../../components/OrganizationContextConflict.tsx'
import type { zoned } from '../../format.ts'
import { useMounted } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import type { UiText } from '../../i18n/translate.ts'
import { BOOKING } from '../../limits.ts'
import { randomHex } from '../../random.ts'

type Receipt = Schemas['BookingSeriesCancellation']
type Cancellation = Schemas['CancelBookingSeries']

export function BookingSeriesCancellationDialog({
  seriesId,
  organizationId,
  attemptRevision,
  currentRevision,
  fromOrdinal,
  onClose,
  onStale,
  onComplete,
}: {
  seriesId: string
  organizationId: string
  attemptRevision: string
  currentRevision: string
  fromOrdinal?: number | undefined
  onClose: () => void
  onStale: () => void
  onComplete: (receipt: Receipt) => void
}) {
  const { t, ui } = useI18n()
  const mounted = useMounted()
  const [reason, setReason] = useState('')
  const [attempt, setAttempt] = useState<{ key: string; body: Cancellation } | null>(null)
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState<UiText | null>(null)
  const [conflict, setConflict] = useState<unknown>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const headingId = useId()
  const descriptionId = useId()
  const reasonId = useId()
  const reviewAgain = stale || (!attempt && attemptRevision !== currentRevision)

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (typeof element.showModal === 'function') element.showModal()
    else element.setAttribute('open', '')
    cancel.current?.focus()
    return () => element.close?.()
  }, [])

  function close() {
    dialog.current?.close?.()
    onClose()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || reviewAgain || conflict) return
    const request = attempt ?? {
      key: randomHex(16),
      body: {
        expectedRevision: attemptRevision,
        ...(fromOrdinal === undefined
          ? { scope: 'all' as const }
          : { scope: 'following' as const, fromOrdinal }),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      },
    }
    setAttempt(request)
    setBusy(true)
    setError(null)
    try {
      const receipt = await unwrap(
        api.POST('/api/v1/booking-series/{id}/cancel', {
          params: {
            path: { id: seriesId },
            header: {
              'idempotency-key': request.key,
              'x-expected-organization-id': organizationId,
            },
          },
          body: request.body,
        }),
      )
      if (!mounted.current) return
      dialog.current?.close?.()
      onComplete(receipt)
    } catch (err) {
      if (!mounted.current) return
      if (isOrganizationContextChanged(err)) setConflict(err)
      else if (err instanceof RequestError && err.code === 'series_changed') {
        setStale(true)
        onStale()
      } else if (!(err instanceof RequestError) || err.status >= 500) {
        // Keep the exact key and body across an uncertain response. A replay may
        // succeed even if a series read has already observed a new revision.
        setError('The cancellation result could not be confirmed. Try again to check the result.')
      } else if (err.status === 429) {
        setError(errorMessage(err))
      } else {
        setAttempt(null)
        setError(
          err instanceof RequestError && err.status === 404
            ? 'This series is unavailable in the current space.'
            : errorMessage(err),
        )
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="one-time-link-dialog"
      aria-labelledby={headingId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
    >
      <h2 id={headingId}>
        {t(fromOrdinal === undefined ? 'Cancel all upcoming' : 'Cancel this and following')}
      </h2>
      <p id={descriptionId}>
        {fromOrdinal === undefined
          ? t('This cancels confirmed occurrences that have not started.')
          : t(
              'This cancels confirmed occurrences from occurrence {ordinal} onward by series order, if they have not started.',
              { ordinal: fromOrdinal },
            )}
      </p>
      <form onSubmit={submit}>
        <Field id={reasonId} label={t('Reason')} optional>
          {(props) => (
            <textarea
              {...props}
              rows={3}
              maxLength={BOOKING.cancelReasonMaxLength}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={attempt !== null || reviewAgain || conflict !== null}
            />
          )}
        </Field>
        {reviewAgain && (
          <p className="alert alert-error" role="alert">
            {t('This series changed. Review the current occurrences before cancelling.')}
          </p>
        )}
        {error && (
          <p className="alert alert-error" role="alert">
            {ui(error)}
          </p>
        )}
        {conflict !== null && <OrganizationContextConflict error={conflict} />}
        <div className="form-actions">
          <button
            type="button"
            className="button button-quiet"
            ref={cancel}
            onClick={close}
            disabled={busy}
          >
            {t(reviewAgain || conflict ? 'Close' : 'Cancel')}
          </button>
          {!reviewAgain && !conflict && (
            <button type="submit" className="button button-danger" disabled={busy}>
              {t(busy ? 'Cancelling…' : attempt ? 'Try again' : 'Confirm series cancellation')}
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}

export function BookingSeriesCancellationSummary({
  result,
  count,
  time,
}: {
  result: Receipt
  count: number
  time: ReturnType<typeof zoned>
}) {
  const { t } = useI18n()
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus the updated receipt each time
  useLayoutEffect(() => heading.current?.focus(), [result])

  return (
    <section className="panel" aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={-1} ref={heading}>
        {t('Series cancellation summary')}
      </h2>
      {(
        [
          ['Cancelled: {count}', result.affected],
          ['Unchanged: {count}', result.unchanged],
        ] as const
      ).map(([label, members]) => (
        <div key={label}>
          <h3>{t(label, { count: members.length })}</h3>
          {members.length > 0 && (
            <ul>
              {members.map((member) => (
                <li key={member.id}>
                  {t('Occurrence {ordinal} of {count}', { ordinal: member.ordinal, count })}
                  {' · '}
                  {time.dateTimeRange(member.start, member.end)}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  )
}
