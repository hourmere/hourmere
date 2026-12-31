import { controlProps, Field, FieldError, type FieldErrors } from '../../components/forms.tsx'
import { TimeZonePicker } from '../../components/TimeZonePicker.tsx'
import { useEntitlementDenied } from '../../EntitlementHint.tsx'
import { useI18n } from '../../i18n/runtime.tsx'
import {
  type RecurrenceDraft,
  recurrenceLabels,
  recurrencePatterns,
  unsupportedRecurrence,
} from './recurrence-form.ts'

const patterns = Object.keys(recurrencePatterns) as RecurrenceDraft['allowedPatterns']

export function RecurrenceEditor({
  draft,
  defaultTimeZone,
  supported,
  errors,
  onChange,
}: {
  draft: RecurrenceDraft
  defaultTimeZone: string
  supported: boolean
  errors: FieldErrors
  onChange: (draft: RecurrenceDraft) => void
}) {
  const { t } = useI18n()
  const denied = useEntitlementDenied(['booking.recurring'])
  return (
    <>
      <label className="checkbox">
        <input
          {...controlProps('recurrence', !supported, errors.recurrence)}
          type="checkbox"
          checked={draft.enabled}
          disabled={(!supported || denied) && !draft.enabled}
          onChange={(event) => {
            const enabled = event.target.checked
            onChange({ ...draft, enabled, timeZone: draft.timeZone || defaultTimeZone })
          }}
        />
        {t('Allow recurring bookings')}
      </label>
      {!supported && (
        <p id="recurrence-hint" className="hint">
          {t(unsupportedRecurrence)}
        </p>
      )}
      {errors.recurrence && <FieldError id="recurrence-error">{errors.recurrence}</FieldError>}
      {draft.enabled && (
        <div className="form-grid">
          <Field
            id="recurrenceTimeZone"
            label={t(recurrenceLabels.recurrenceTimeZone)}
            error={errors.recurrenceTimeZone}
            className="form-span-3"
          >
            {(control) => (
              <TimeZonePicker
                control={control}
                value={draft.timeZone}
                onChange={(timeZone) => onChange({ ...draft, timeZone })}
              />
            )}
          </Field>
          <fieldset
            className="form-fieldset stack"
            aria-describedby={errors.recurrencePatterns ? 'recurrencePatterns-error' : undefined}
          >
            <legend>{t(recurrenceLabels.recurrencePatterns)}</legend>
            {errors.recurrencePatterns && (
              <FieldError id="recurrencePatterns-error">{errors.recurrencePatterns}</FieldError>
            )}
            {patterns.map((pattern) => (
              <label key={pattern} className="checkbox">
                <input
                  type="checkbox"
                  checked={draft.allowedPatterns.includes(pattern)}
                  onChange={(event) => {
                    const selected = draft.allowedPatterns.filter((entry) => entry !== pattern)
                    if (event.target.checked) selected.push(pattern)
                    onChange({ ...draft, allowedPatterns: selected })
                  }}
                />
                {t(recurrencePatterns[pattern])}
              </label>
            ))}
          </fieldset>
          <Field
            id="recurrenceMaxOccurrences"
            label={t(recurrenceLabels.recurrenceMaxOccurrences)}
            error={errors.recurrenceMaxOccurrences}
            className="form-span-3"
          >
            {(control) => (
              <input
                {...control}
                inputMode="numeric"
                value={draft.maxOccurrences}
                onChange={(event) => onChange({ ...draft, maxOccurrences: event.target.value })}
              />
            )}
          </Field>
        </div>
      )}
    </>
  )
}
