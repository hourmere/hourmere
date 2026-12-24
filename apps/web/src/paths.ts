// Addresses of the app's pages. Signed-in pages live under /app; the root belongs to public
// booking pages (/{handle}/{slug}), and /sign-in stays where it is.

export const APP_BASE = '/app'

export const PATHS = {
  /** The default signed-in page (/app redirects there). */
  home: APP_BASE,
  join: `${APP_BASE}/join`,
  eventTypes: `${APP_BASE}/event-types`,
  newEventType: `${APP_BASE}/event-types/new`,
  availability: `${APP_BASE}/availability`,
  newSchedule: `${APP_BASE}/availability/new`,
  troubleshootAvailability: `${APP_BASE}/availability/troubleshoot`,
  bookings: `${APP_BASE}/bookings`,
  bookingSeries: `${APP_BASE}/booking-series`,
  meetingPolls: `${APP_BASE}/meeting-polls`,
  newMeetingPoll: `${APP_BASE}/meeting-polls/new`,
  routingForms: `${APP_BASE}/routing-forms`,
  newRoutingForm: `${APP_BASE}/routing-forms/new`,
  workflows: `${APP_BASE}/workflows`,
  newWorkflow: `${APP_BASE}/workflows/new`,
  teamBookings: `${APP_BASE}/team/bookings`,
  analytics: `${APP_BASE}/analytics`,
  conferences: `${APP_BASE}/conferences`,
  calendars: `${APP_BASE}/calendars`,
  connectedApps: `${APP_BASE}/connected-apps`,
  apiKeys: `${APP_BASE}/api-keys`,
  auditLog: `${APP_BASE}/audit-log`,
  teamMembers: `${APP_BASE}/team/members`,
  teamSettings: `${APP_BASE}/team/settings`,
  settings: `${APP_BASE}/settings`,
  deleteAccount: '/app/settings/delete-account',
  deleteTeam: '/app/settings/delete-team',
  accountDeletion: '/app/deletion/account',
  teamDeletion: '/app/deletion/team',
  sso: '/app/settings/sso',
  ssoDomainSettings: '/app/settings/sso/domains',
  ssoRecovery: '/app/settings/sso/recovery',
  mailboxProof: `${APP_BASE}/mailbox-proof`,
  newTeam: `${APP_BASE}/teams/new`,
  signIn: '/sign-in',
} as const

export const eventTypePath = (id: string) => `${PATHS.eventTypes}/${encodeURIComponent(id)}`
export const schedulePath = (id: string) => `${PATHS.availability}/${encodeURIComponent(id)}`
export const bookingPath = (id: string) => `${PATHS.bookings}/${encodeURIComponent(id)}`
export const bookingSeriesPath = (id: string) => `${PATHS.bookingSeries}/${encodeURIComponent(id)}`
export const workflowEditPath = (id: string) => `${PATHS.workflows}/${encodeURIComponent(id)}/edit`
export const workflowRunHistoryPath = (id: string) =>
  `${PATHS.workflows}/${encodeURIComponent(id)}/runs`
export const meetingPollPath = (id: string, organizationId: string) =>
  `${PATHS.meetingPolls}/${encodeURIComponent(id)}?${new URLSearchParams({ organizationId })}`
export const routingFormPath = (id: string, organizationId: string) =>
  `${PATHS.routingForms}/${encodeURIComponent(id)}?${new URLSearchParams({ organizationId })}`

/** Personal and team booking paths are independent of the sharing origin. */
export const publicPagePath = (handle: string, slug: string) =>
  `/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}`

/** A team directory and its booking pages use the exact-case team slug. */
export const publicTeamHomePath = (teamSlug: string) => `/team/${encodeURIComponent(teamSlug)}`
export const publicTeamEventPath = (teamSlug: string, slug: string) =>
  `${publicTeamHomePath(teamSlug)}/${encodeURIComponent(slug)}`

export const TEAM_SLUG_FIELD_HINT =
  'Use only letters A–Z, digits and hyphens. This appears in your team’s booking links.'

/** The complete rule, for an address that breaks it. */
export const TEAM_LINK_SLUG_HINT =
  'Choose a non-reserved team slug of 1–64 ASCII letters, digits or hyphens. Start and end with a letter or digit. New slugs are saved in lowercase.'
