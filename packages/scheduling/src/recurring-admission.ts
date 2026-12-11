import { DomainError } from './errors.ts'

export interface RecurringBookingAdmissionDeps {
  /** The instance's resolved admission setting. */
  recurringBookingsEnabled?: boolean | undefined
}

export function recurringBookingAdmissionEnabled(
  deps: RecurringBookingAdmissionDeps = {},
): boolean {
  return deps.recurringBookingsEnabled === true
}

export function assertRecurringBookingAdmission(deps: RecurringBookingAdmissionDeps): void {
  if (!recurringBookingAdmissionEnabled(deps))
    throw new DomainError('invalid', 'recurrence_not_supported', 'Recurring bookings are disabled.')
}
