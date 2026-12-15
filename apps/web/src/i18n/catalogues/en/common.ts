import { booking } from './common/booking.ts'
import { bookingManagement } from './common/booking-management.ts'
import { bookingPayments } from './common/booking-payments.ts'
import { meetingLocations } from './common/meeting-locations.ts'
import { meetingPolls } from './common/meeting-polls.ts'
import { routingForms } from './common/routing-forms.ts'
import { shared } from './common/shared.ts'
import { signIn } from './common/sign-in.ts'

// English source messages; other catalogues may translate any subset.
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
