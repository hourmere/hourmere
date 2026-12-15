import { booking } from './common/booking.ts'
import { bookingManagement } from './common/booking-management.ts'
import { bookingPayments } from './common/booking-payments.ts'
import { meetingLocations } from './common/meeting-locations.ts'
import { meetingPolls } from './common/meeting-polls.ts'
import { routingForms } from './common/routing-forms.ts'
import { shared } from './common/shared.ts'
import { signIn } from './common/sign-in.ts'

// Public/shared UI messages. Admin messages live in a lazy catalog.
export const common = {
  ...booking,
  ...bookingManagement,
  ...bookingPayments,
  ...meetingLocations,
  ...meetingPolls,
  ...routingForms,
  ...shared,
  ...signIn,
} as const
