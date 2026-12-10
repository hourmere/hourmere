import type { EventType } from '../../api/resources.ts'
import { type FieldErrors, parseWhole } from '../../components/forms.tsx'
import { isKnownTimeZone } from '../../format.ts'
import { type MessageKey, msg } from '../../i18n/translate.ts'
import { RECURRENCE } from '../../limits.ts'

type Recurrence = NonNullable<EventType['recurrence']>
export const recurrencePatterns = {
  weekly: 'Weekly',
  fortnightly: 'Every two weeks',
  monthly_weekday: 'Monthly by weekday',
} as const satisfies Record<Recurrence['allowedPatterns'][number], MessageKey>

export const recurrenceLabels = {
  recurrence: 'Recurring bookings',
  recurrenceTimeZone: 'Time zone',
  recurrencePatterns: 'Allowed patterns',
  recurrenceMaxOccurrences: 'Maximum occurrences',
} as const satisfies Record<string, MessageKey>

export const unsupportedRecurrence = 'Group and paid event types do not support recurring bookings.'

export interface RecurrenceDraft {
  enabled: boolean
  timeZone: string
  allowedPatterns: Recurrence['allowedPatterns']
  maxOccurrences: string
}

export function recurrenceFromSettings(recurrence?: EventType['recurrence']): RecurrenceDraft {
  return {
    enabled: recurrence != null,
    timeZone: recurrence?.timeZone ?? '',
    allowedPatterns: recurrence?.allowedPatterns ?? [],
    maxOccurrences: String(recurrence?.maxOccurrences ?? RECURRENCE.maxOccurrences),
  }
}

export function comparableRecurrence(draft: RecurrenceDraft): string {
  const count = parseWhole(draft.maxOccurrences)
  return JSON.stringify(
    draft.enabled
      ? [
          draft.timeZone.trim(),
          draft.allowedPatterns.toSorted(),
          Number.isInteger(count) ? count : draft.maxOccurrences.trim(),
        ]
      : null,
  )
}

export function validateRecurrence(draft: RecurrenceDraft, supported: boolean): FieldErrors {
  if (!draft.enabled) return {}
  if (!supported) return { recurrence: unsupportedRecurrence }

  const errors: FieldErrors = {}
  const { minOccurrences, maxOccurrences } = RECURRENCE
  const count = parseWhole(draft.maxOccurrences)
  if (!draft.allowedPatterns.length)
    errors.recurrencePatterns = 'Select at least one recurrence pattern.'
  if (!draft.timeZone.trim()) errors.recurrenceTimeZone = 'Choose a time zone.'
  else if (!isKnownTimeZone(draft.timeZone.trim()))
    errors.recurrenceTimeZone = 'Choose a time zone from the list, e.g. Europe/Berlin.'
  if (
    count === null ||
    !Number.isInteger(count) ||
    count < minOccurrences ||
    count > maxOccurrences
  )
    errors.recurrenceMaxOccurrences = msg('Enter a whole number from {min} to {max}.', {
      min: minOccurrences,
      max: maxOccurrences,
    })
  return errors
}

/** Used after validation. Null explicitly clears an existing setting. */
export function recurrenceInput(draft: RecurrenceDraft): Recurrence | null {
  return draft.enabled
    ? {
        timeZone: draft.timeZone.trim(),
        allowedPatterns: draft.allowedPatterns,
        maxOccurrences: Number(draft.maxOccurrences),
      }
    : null
}
