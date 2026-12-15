import { AvailabilityInputError, validateTimeZone } from '@hourmere/core'
import { z } from 'zod'
import { DomainError } from './errors.ts'
import {
  type RecurringBookingAdmissionDeps,
  recurringBookingAdmissionEnabled,
} from './recurring-admission.ts'
import { MAX_RECURRING_OCCURRENCES, MIN_RECURRING_OCCURRENCES } from './recurring-rules.ts'

const patterns = ['weekly', 'fortnightly', 'monthly_weekday'] as const
const settings = {
  timeZone: z.string().min(1).describe('IANA time zone used to expand series dates.'),
  allowedPatterns: z
    .array(z.enum(patterns))
    .min(1)
    .max(patterns.length)
    .meta({ uniqueItems: true }),
  maxOccurrences: z.int().min(MIN_RECURRING_OCCURRENCES).max(MAX_RECURRING_OCCURRENCES),
}

export const recurrenceSchema = z.object(settings)
export const recurrenceInputSchema = z.strictObject({
  ...settings,
  maxOccurrences: settings.maxOccurrences
    .optional()
    .describe(`Maximum occurrences per series. Defaults to ${MAX_RECURRING_OCCURRENCES}.`),
})

export type EventRecurrence = z.infer<typeof recurrenceSchema>
export type EventRecurrenceInput = z.infer<typeof recurrenceInputSchema>

export class EventRecurrenceError extends DomainError {
  readonly field = 'recurrence'

  constructor(code: 'invalid_recurrence' | 'recurrence_not_supported', message: string) {
    super('invalid', code, message)
  }
}

function timeZoneName(value: string): string | undefined {
  try {
    return validateTimeZone(value)
  } catch (error) {
    if (!(error instanceof AvailabilityInputError)) throw error
  }
}

/** Stored settings remain visible to authorized editors even if their zone is no longer valid. */
export function readEventRecurrence(value: unknown): EventRecurrence | null {
  const parsed = recurrenceSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** The only series settings published to invitees. Invalid stored settings stay private. */
export function publicEventRecurrence(
  value: unknown,
  deps: RecurringBookingAdmissionDeps = {},
): EventRecurrence | undefined {
  if (!recurringBookingAdmissionEnabled(deps)) return undefined
  const recurrence = readEventRecurrence(value)
  if (
    recurrence &&
    timeZoneName(recurrence.timeZone) &&
    new Set(recurrence.allowedPatterns).size === recurrence.allowedPatterns.length
  )
    return recurrence
}

/** Undefined leaves the stored setting alone, including an equivalent resend while off. */
export function eventRecurrenceChange(
  value: unknown,
  saved: unknown,
  deps: RecurringBookingAdmissionDeps,
): EventRecurrence | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return saved == null ? undefined : null
  const enabled = recurringBookingAdmissionEnabled(deps)
  const current = readEventRecurrence(saved)
  const parsed = recurrenceInputSchema.safeParse(value)
  if (parsed.success) {
    const {
      allowedPatterns,
      maxOccurrences = MAX_RECURRING_OCCURRENCES,
      timeZone: suppliedZone,
    } = parsed.data
    const timeZone = timeZoneName(suppliedZone)
    const distinct = new Set(allowedPatterns).size === allowedPatterns.length
    if (
      current &&
      (suppliedZone === current.timeZone ||
        (timeZone !== undefined && timeZone === timeZoneName(current.timeZone))) &&
      maxOccurrences === current.maxOccurrences &&
      allowedPatterns.length === current.allowedPatterns.length &&
      distinct &&
      allowedPatterns.every((pattern) => current.allowedPatterns.includes(pattern))
    )
      return undefined
    if (enabled && timeZone !== undefined && distinct)
      return { timeZone, allowedPatterns, maxOccurrences }
  }
  if (!enabled)
    throw new EventRecurrenceError('recurrence_not_supported', 'Recurring bookings are disabled.')
  throw new EventRecurrenceError(
    'invalid_recurrence',
    'Use an IANA time zone, distinct supported patterns and a valid maximum occurrence count.',
  )
}

export function assertEventSupportsRecurrence(bookingMode: string, paid: boolean): void {
  if (bookingMode === 'group' || paid)
    throw new EventRecurrenceError(
      'recurrence_not_supported',
      'Group and paid event types do not support recurring bookings.',
    )
}
