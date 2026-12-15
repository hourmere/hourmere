import { analytics } from './admin/analytics.ts'
import { apiKeys } from './admin/api-keys.ts'
import { auditLog } from './admin/audit-log.ts'
import { availability } from './admin/availability.ts'
import { bookingHandoff } from './admin/booking-handoff.ts'
import { bookingLinks } from './admin/booking-links.ts'
import { bookingNotifications } from './admin/booking-notifications.ts'
import { bookings } from './admin/bookings.ts'
import { branding } from './admin/branding.ts'
import { calendars } from './admin/calendars.ts'
import { conferenceAccounts } from './admin/conference-accounts.ts'
import { customRoles } from './admin/custom-roles.ts'
import { eventTypeLocations } from './admin/event-type-locations.ts'
import { eventTypeQuestions } from './admin/event-type-questions.ts'
import { eventTypeTiming } from './admin/event-type-timing.ts'
import { eventTypes } from './admin/event-types.ts'
import { meetingPolls } from './admin/meeting-polls.ts'
import { routingForms } from './admin/routing-forms.ts'
import { scim } from './admin/scim.ts'
import { settings } from './admin/settings.ts'
import { setupGuide } from './admin/setup-guide.ts'
import { shared } from './admin/shared.ts'
import { signIn } from './admin/sign-in.ts'
import { slack } from './admin/slack.ts'
import { ssoAccess } from './admin/sso-access.ts'
import { ssoAdmin } from './admin/sso-admin.ts'
import { team } from './admin/team.ts'
import { teamBookings } from './admin/team-bookings.ts'
import { teamInvitations } from './admin/team-invitations.ts'
import { teamMembers } from './admin/team-members.ts'
import { teamReadiness } from './admin/team-readiness.ts'
import { waitlist } from './admin/waitlist.ts'
import { webhooks } from './admin/webhooks.ts'
import { workflows } from './admin/workflows.ts'

// Other catalogues may translate any subset of the English source messages.
export const admin = {
  ...analytics,
  ...apiKeys,
  ...auditLog,
  ...availability,
  ...bookingHandoff,
  ...bookingLinks,
  ...bookingNotifications,
  ...bookings,
  ...branding,
  ...calendars,
  ...conferenceAccounts,
  ...customRoles,
  ...eventTypeLocations,
  ...eventTypeQuestions,
  ...eventTypeTiming,
  ...eventTypes,
  ...meetingPolls,
  ...routingForms,
  ...scim,
  ...settings,
  ...setupGuide,
  ...shared,
  ...signIn,
  ...slack,
  ...ssoAccess,
  ...ssoAdmin,
  ...team,
  ...teamBookings,
  ...teamInvitations,
  ...teamMembers,
  ...teamReadiness,
  ...waitlist,
  ...webhooks,
  ...workflows,
} as const
