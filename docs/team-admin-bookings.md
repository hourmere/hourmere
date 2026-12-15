# Team administrator booking fields

This page fixes the data boundary for team administrators from the team access policy.
`GET /api/v1/team/bookings` lists bookings of the browser session's current team, including
bookings hosted by other members. It requires the shared `teamManagementAccess` middleware:
a current verified session and a current exact owner/admin role in a non-personal organization.
Missing or invalid sessions, ordinary or removed members, personal organizations and
API-key/OAuth callers receive the same `403 team_management_access_denied`.
Any Authorization header selects the agent credential boundary and is denied, even with
a valid owner/admin session cookie. The response does not reveal team existence or key validity.
The route preserves the shared caller middleware's Origin/Referer handling.

`GET /api/v1/team/bookings/{id}` applies the same access check and returns one booking
through this same whitelist. A missing booking or a booking outside the current team
receives `404 booking_not_found`. Both reads accept the existing expected-organization
header, so a page opened in another still-authorized team receives context-change recovery
before any booking data. Email deep links can use this limited detail after the server
resolves that the caller is a current owner/admin of the booking's team.

`GET /api/v1/bookings/{id}/attendees` and attendance marking follow the same
browser-session-only boundary for team owners/admins who do not host the booking. API
keys of any scope and MCP OAuth may read or change attendees only on bookings the caller
hosts in the current organization. For a non-host booking they receive the same
`booking_not_found` response as for a missing booking, without disclosing its existence.
This also applies to MCP attendance tools and the CLI attendance commands.

The scheduling service exports `listTeamAdminBookings`, `getTeamAdminBooking`,
`TeamAdminBookingListItemSchema` and `TeamAdminBookingListPageSchema` for these reads.
The base `TeamAdminBookingSchema`,
`TeamAdminBookingPageSchema` and `toTeamAdminBooking` retain the original projection used
by member departure and removal responses.

List items use this explicit whitelist:

| Field | Purpose |
|---|---|
| `id` | Identify the booking to inspect or coordinate cancellation. |
| `status` | `confirmed` or `cancelled`, including cancelled reschedule predecessors. |
| `isRescheduled` | Read-only boolean: a cancelled booking has a successor in this team. The UI labels it **Rescheduled**; status filters still treat it as `cancelled`. No successor or chain identifier is exposed. |
| `start`, `end` | Stored booking instants in UTC. |
| `cancelledAt` | Cancellation instant, or null. |
| `eventType` | `{ id, title, publicBookingPath }` for the activity; title is null for a deleted activity, and the object is null when no association remains. The additive, nullable path is present only while the activity exists, is enabled and resolves through its public booking endpoint. |
| `hosts` | Saved booking hosts as `{ userId, name, timeZone, isCurrentMember }`, preserving the actual assignment rather than exposing the current event host pool. The two additive fields are nullable. The zone comes only from the host's public profile; membership refers to this booking's team. |
| `canManageNoShow` | Additive boolean indicating whether attendance can currently be changed: after the scheduled start, while confirmed and not imported read-only. |
| `attendees` | `{ id, name, email, timeZone, isBooker, noShowMarkedAt, noShowMarkedBy }` for the invitee and guests. Each row has its own attendee ID, even when emails match. The nullable marker fields record the marking instant and account ID; both are null when unmarked. IDs and marker fields are additive. |

The ordinary list envelope contains `data` and opaque `nextCursor` (null on the last page).
The additional fields are read-only and limited to these list/detail reads. A missing public profile
produces a null host zone; private schedule and calendar data are never a fallback.
An enabled event can retain its public path after its host configuration is repaired,
while the original booking host still has `isCurrentMember: false`.

The web cancellation confirmation shows the appointment in the viewer's zone and in each
known host zone that differs. Manual rebooking steps appear only when a saved host's
membership is explicitly false. They link to `publicBookingPath` when available and
explain that the event is no longer bookable when it is null.

It accepts the existing booking filters: start `from` inclusive and `to` exclusive,
`endAfter` exclusive and `endTo` inclusive, and `status` (`confirmed` or `cancelled`).
`order` is `asc` by default or `desc`; `limit` is 1–100, default 50. Follow `nextCursor` as
`cursor`, keeping the same filters and order. Pages use stored start time with microsecond
precision and ID as an exclusive keyset boundary. Inserts before that boundary do not shift
later pages; new rows after it can appear. Collective bookings occupy one row regardless of
their host count. Reschedule predecessors remain `cancelled`, with successors listed as
their own bookings; reschedule-chain identifiers are excluded.

The internal validation schemas are strict, including the nested activity, hosts and
attendees. The published response schemas use the same fields and remain open for additive
v1 changes. The mapper constructs new objects and arrays from named fields; it does not
filter, extend or spread the host booking DTO.

All custom answers are excluded: no question has been classified as essential for team
administration. Management tokens and hashes, personal calendar copies, calendar names,
private events and busy-time contents, credentials, conference organizer identity and
owner-only retry/start capabilities are excluded. Free-text booking titles and cancellation
reasons, source attribution identifiers and reschedule-chain identifiers are also outside this
minimum whitelist.

No location or conference URL is returned, including an otherwise ready participant URL.
Team administration alone does not establish participant-link visibility. This rule also
excludes stale, pending, failed, cancelled and replaced conference links without depending
on asynchronous provider cleanup. Any future link field needs an explicit visibility
contract and current booking/conference snapshot checks before expanding this whitelist.

`TeamAdminBookingRecord` is an internal read model, not an authorization result. Before
calling the mapper, the route applies the shared team-management access check and the
service rechecks current access, scopes every booking to the authorized team, reads current
booking state, and loads only that booking's hosts and attendees. Event metadata comes from
its associated event type in that team, with a null title after soft deletion. Existing host,
public, management-token and agent interfaces keep their contracts. This endpoint grants
read access only.

## CSV exports

`GET /api/v1/bookings/export.csv` in a team organization uses the same live verified
browser-session and exact owner/admin check, including session expiry and current active
organization. API keys and MCP OAuth grants cannot export team data and receive
`403 team_management_access_denied`. A personal export retains the full personal columns
on browser, REST, MCP-pointer and CLI surfaces; no key scope grants team-wide export access.

Team CSV columns are `id`, `event_type_id`, `event_type`, `start`, `end`, `start_utc`,
`end_utc`, `status`, `invitee_name`, `invitee_email`, `guests_count`, `hosts`,
`cancelled_at` and `time_zone`. Local times and the display zone derive only from the
already-readable booking instants. `hosts` contains saved host IDs and names only,
including former members, with no email addresses. Deleted event titles are empty.
The CSV excludes custom answers, free-text booking titles, cancellation reasons, location
metadata/links, attribution and creation timestamps. It does not widen the whitelist above.
The same bounded range, streaming limits and file privacy guidance apply as documented in
[CSV booking exports](https://hourmere.com/docs/booking-export).

## Bulk cancellation

Bulk cancellation is off by default pending operator acceptance. Enable it with
`TEAM_BOOKING_BULK_CANCELLATION_ENABLED=true` on the app server and any separate workers.
While the switch is off, list responses omit page proofs and the bulk routes return 404.
Team administrators can still cancel individual bookings.

When enabled, an opted-in list read also returns `bulkPageToken` and `bulkPageExpiresAt`.
The proof covers a single returned page. The confirmation shows the applied filters.
Custom end-time bounds replace the tab’s time range, so the confirmation shows those
bounds and omits the tab label. The preview and status interfaces return booking
IDs and outcome codes. The browser uses the existing list fields for recognizable labels
in the confirmation and keeps only the submitted receipt reference for recovery in the
current tab. See the [bulk cancellation contract](team-booking-bulk-cancellation.md) for
authorization and execution details.

## Departure handoff

When the operator enables departure handoff, current team owners and admins can preview and
confirm a replacement in **Team bookings**. The booker and every distinct guest mailbox must
accept the same version, and confirmation rechecks the exact proposed slot and current team
authority. [Departure booking handoff](https://hourmere.com/docs/booking-handoffs) describes
the browser flow, participant decisions and REST controls. See the
[handoff contract](member-departure-handoff.md#staged-administrator-flow) for the authorization
and data boundaries.
