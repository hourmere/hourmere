# Changelog

User-visible changes to Hourmere are recorded here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Releases use
[Semantic Versioning](https://semver.org/).

Release candidate notes for the first stable release, planned for **2026-11-30**.
This section does not mean that a release or public image has been published. The owner
must approve publication through the [release workflow](https://github.com/hourmere/hourmere/blob/main/docs/releasing.md).

## [Unreleased → 1.0.0]

### Added

- The dashboard separates **Personal settings**, **Team members** and **Team settings**.
  Creating a team opens its members page. Switch spaces from the navigation menu,
  including on phones. Configured teams see SSO and SCIM controls expanded.
  Names and other user text retain their reading direction alongside interface labels.
- The [event editor](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/event-types.md)
  starts with the essentials, groups optional controls under **More settings** and
  opens sections that need attention. Personal owners and team owners or admins can
  preview drafts and duplicate event types. The team event list prompts hosts to
  **Set your weekly hours** when needed. **View and share** offers the saved
  booking link and embed code.
  For a new round-robin pool, a preselected checkbox requests activation after saving.
  If activation fails, the saved pool stays available for correction.
- Hosts can copy weekly hours across days and save hours and date overrides together.
  Personal owners and team owners or admins can [troubleshoot availability](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/availability-troubleshooting.md)
  for a specific event and day in the dashboard, REST, MCP or CLI. API keys need `full` scope.
- [Group events](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/group-events.md)
  let a single host offer 2–100 independent seats per time. Invitees see remaining
  capacity. Hosts can review the private roster and cancel one seat or the whole occurrence.
- [Booking waitlists](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/booking-waitlist.md)
  require SMTP and opt-in per eligible single-host event, including group events.
  When no times are open in the selected period, invitees can verify their email
  to hear about openings at the default length. Notifications reserve no time or seat.
  Personal owners and team owners or admins can manage entries in the dashboard,
  REST, MCP and CLI. Turning off a waitlist clears its contacts and revokes pending work.
- [Meeting polls](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/meeting-polls.md)
  let organizers propose 2–20 times, invite voters or share a public link, and
  schedule one booking after reviewing votes. Voting reserves no time. Organizers
  can manage polls in the dashboard, REST, MCP and CLI.
- [Recurring bookings](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/recurring-bookings.md)
  support 2–12 weekly, fortnightly or monthly appointments booked together.
  Bookers can move one occurrence or cancel one or more dates. To offer new series,
  set `RECURRING_BOOKINGS_ENABLED=true` (default off) and configure the event type.
  Turning it off blocks new series and previews. Existing series remain manageable.
- [Calendar replies](https://github.com/hourmere/hourmere/blob/main/docs/calendar-replies.md)
  are off by default. Keep processing off in production and Cloud v1. In self-hosted
  tests, current hosts can see responses to eligible new invitations in the dashboard
  and REST booking detail and receive notices for declines and changes. Invitations
  still use `RSVP=FALSE`. Intake limits bound body reads and queued mail.
  Disabling processing invalidates queued replies even after re-enabling it.
- [Account and team deletion](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/account-deletion.md)
  is off by default (`ACCOUNT_DELETION_ENABLED`). Only owners can request team deletion.
  Confirmation in the browser suspends access immediately. Keep the private receipt
  to check progress or recover.
  Cancel before 28 days have elapsed. The live-data purge deadline
  is 30 days, and recovery does not restore cancelled meetings.
- `HOURMERE_DEPLOYMENT` defaults to `self-hosted`, which ignores plans. The opt-in
  [Cloud profile](https://github.com/hourmere/hourmere/blob/main/docs/cloud-deployment.md)
  requires a default plan for new spaces. Check the current space's features and limits
  in the dashboard, REST, MCP or CLI. API keys and MCP OAuth share a per-space budget
  of 60 requests per minute on Free and 600 on Pro and Team, subject to operator limits.
  Assigned spaces start with no approved embed origins and can allow sites within the
  operator's list. Eligible Pro and Team spaces automatically hide the booking page
  and embed credit.
- [Custom booking domains](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/custom-domain-setup.md)
  are off by default (`CUSTOM_DOMAINS_ENABLED=false`) and unavailable in Cloud v1.
  For isolated self-hosted tests, configure the dedicated ingress, set
  `CUSTOM_DOMAINS_ENABLED=true` and verify DNS ownership.
- The Hourmere Cloud website has a separate signup waitlist. Joining it does not
  create an account or enroll anyone in a booking waitlist.

- Routing forms ask invitees questions and offer a booking or show a message based on
  their answers. Hosts can manage forms, inspect saved answers and include them in
  personal booking exports. Routing is on by default for unset or empty
  `ROUTING_FORMS_ENABLED`. Explicit `false` or a legacy personal `route` handle
  keeps routing off. See the [routing forms guide](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/routing-forms.md).

- Booking workflows send a conditional email or signed webhook on a booking change
  or timer. Owners and admins can preview rules and inspect run history in the app,
  REST, MCP and CLI. Workflows are enabled by default for unset or empty
  `WORKFLOWS_ENABLED`, including on upgrades. Set `WORKFLOWS_ENABLED=false` across web
  and worker to pause capture and delivery admissions.
  A slow workflow webhook receiver can no longer delay a booking's cancellation or reschedule. See the
  [workflow operating guide](https://github.com/hourmere/hourmere/blob/main/docs/workflows.md#operating-guide).

- Organization single sign-on through OIDC and SAML 2.0 is available on every
  instance, including self-hosted installations. Both protocols are on by default, including
  on upgrades with empty or unset settings. Teams configure a provider and enable enforcement
  separately. Turn off either protocol with `SSO_OIDC_ENABLED=false` or `SSO_SAML_ENABLED=false`.
  Turning a protocol off suspends its browser proofs and delegations while stored team
  enforcement continues. Enforced teams require live browser proof or a valid
  delegation for an API key or MCP OAuth grant.
  Enrolled owners can recover through their Hourmere mailbox, and
  operators can turn off enforcement without reaching the identity provider. See the
  [single sign-on guide](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/sso.md).

- SCIM 2.0 provisioning for team Users and explicitly mapped child-team Groups,
  available on every instance without a paid plan. Discovery, directory membership
  lifecycle, team credential revocation and child-team audit records ship together.
  Provisioning is enabled by default, including on upgrades with an empty
  `SCIM_PROVISIONING_ENABLED`. Operators can disable it while keeping existing
  records and suspensions. See the [provider matrix and rollback drill](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/scim.md).

- Audit log reading and retention: owners and admins filter their team's or personal
  space's audit log by time, actor and action on a new admin page and through REST, MCP and
  the CLI. API keys need `full` scope. MCP also accepts authorized OAuth grants.
  Owners choose to keep it forever or 30–3650 days over
  the operator's `AUDIT_LOG_RETENTION_DAYS` default (`forever`); the worker deletes older
  events hourly and never anything younger than 30 days.
- Private per-attendee no-show marking after the scheduled start, with dashboard, REST,
  MCP and CLI access for hosts and browser-session access for team owners/admins. Optional
  `booking.attendee_no_show_changed` webhooks report actual changes without attendee contacts.
  Hosts and team owners/admins can mark and clear no-shows directly from the booking lists.
  Booking activity adds a `noShows` count (each currently marked attendee on a still-confirmed
  booking, by the meeting's local date) in the dashboard, REST, the new MCP tool
  `get_booking_activity` and the new CLI command `booking-activity`.
- `security.txt` on hourmere.com and www.hourmere.com lists Hourmere's private vulnerability
  reporting channels.
- Self-hosted operators can allow exact private webhook hosts or IP/CIDR and port ranges
  with `WEBHOOK_PRIVATE_TARGETS`, including signed HTTP delivery to same-network n8n/LAN
  receivers. The default remains public HTTPS only; metadata addresses remain forbidden.
  Web and worker must share the setting; Hourmere Cloud must never set it.
- Hosts can offer 1–12 meeting lengths on one event type in the editor, REST, MCP and CLI,
  with an explicit default. Invitees choose a length before selecting an available time.
- Hosts can offer up to five [location choices](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/location-choices.md)
  of different kinds, including a phone call using a number the invitee supplies.
  Moving a booking preserves its chosen location. Group seats share one location.
- Hosts can set daily, weekly and monthly booking limits per event type in the editor,
  REST, MCP and CLI. Limits use each host’s schedule time zone; lowering a ceiling
  does not cancel existing bookings.
- Personal booking pages and direct-link unlisted event types, with configurable duration,
  booking questions, locations, buffers, minimum notice, booking windows and booking limits.
  Working-hours schedules, date overrides and IANA time zones account for daylight saving.
- [One-time booking links](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/one-time-links.md)
  can expire, be revoked or prefill editable invitee details. Only a successful
  booking consumes the link. The event's ordinary booking address remains reusable.
- Links can suggest a start time without holding it. With `SLOT_SNIPPETS_ENABLED=true`
  (default off), the app, REST, MCP and CLI can format 1–10 open times for email.
- After confirmation, an event can offer a **Continue** link to an HTTPS destination.
  Sharing the invitee's name or email and navigating an embed's parent page require
  separate opt-ins.
- Team invitations and organization roles; single-host team events, collective meetings
  with two to eight required hosts, and explicitly activated equal-rotation round-robin
  pools with one to eight hosts.
- Team owners and admins can review member setup without seeing private calendar details,
  track invitation delivery, resend or cancel invitations and replace expired ones.
  Members review invitations before joining. Leaving or removing a member shows
  affected events and bookings first. Existing bookings stay in place.
- Team owners and admins can edit the team name and address. Changing the address reserves
  the previous one for 90 days. Operators can publish a [team directory](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/team-public-home.md)
  of listed events at `/team/{teamSlug}` by adding the team's UUID to
  `TEAM_PUBLIC_HOME_ORGANIZATION_IDS` (empty by default).
- Team owners and admins can review and cancel eligible bookings across hosts
  in **Team bookings** with a browser session. After cancellation, hosts can share
  the current booking link when available. Cancellation frees the time or seat.
- Browser-only ownership transfer defaults off. For testing, setting
  `TEAM_OWNERSHIP_TRANSFER_ENABLED=true` on web and worker lets a verified owner
  transfer ownership in the browser after both parties verify and the recipient
  confirms. The former owner becomes an admin.
- Bulk cancellation defaults off. With `TEAM_BOOKING_BULK_CANCELLATION_ENABLED=true`
  on web and worker, team owners and admins can use the browser to preview and
  cancel up to 25 eligible bookings on one page and check each result.
- Departure handoff defaults off. For testing, configure SMTP and set
  `DEPARTURE_HANDOFFS_ENABLED=true` on web and worker. Team owners and admins can
  [propose a replacement host](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/booking-handoffs.md)
  for eligible single-host appointments. The booker and every guest must agree
  to the same proposal before the original booking can be replaced.
- Invitee and host booking management: create, reschedule, cancel and browse history.
  Hosts can search their bookings, review cancelled meetings and step through a
  detail panel without losing their place in the list. Booking records keep creation
  and cancellation sources separate.
  Invitees manage bookings without an account through private links; host moves preserve
  their existing links. Transactional conflict checks prevent double-booking, and booking
  creation supports idempotent retries.
- Hosts can [request another time](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/request-reschedule.md)
  while the original booking stays confirmed, even if the request expires.
  Optional invitee change deadlines follow the booking through moves. The cancellation
  deadline also closes rescheduling. Hosts retain control after either deadline.
- Personal owners and team owners or admins can [export bookings as CSV](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/booking-export.md)
  with filters, a date range and spreadsheet formula protection. Team exports require
  a verified browser session. Personal exports also support REST and CLI access.
  `BOOKING_EXPORT_MAX_CONCURRENT` defaults to two exports per process.
- A local operator CLI previews and applies [Cal.com and cal.diy imports](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/calcom-import.md)
  for consenting account holders. Event types arrive as inactive drafts. Bookings
  block time locally and remain read-only, with no outgoing mail, calendar writes
  or webhooks. Manage them in the original system.
- Individual booking pages show the host's time zone, and public booking pages remember
  the visitor's chosen zone. Each private manage link starts in the booking's saved invitee
  zone. Booking emails include readable zone names and date-specific GMT offsets; host
  emails also show the invitee's local time when their zones differ.
- Hosts can save their time format and first day of the week across spaces.
  Visitors choose their own display preferences. On phones, selecting a time
  brings the details form into view and confirmation stays below its fields.
- Personal owners and team owners or admins can set a logo and primary colour for booking
  pages, embeds and HTML booking mail. Personal pages show a host image or initials.
  Listed booking links have social preview images. Unlisted events use generic artwork.
- Passwordless email-link sign-in, optional Google and Microsoft sign-in, verified-email
  accounts, controlled registration, organization-bound API keys and account settings.
- A branded sign-in confirmation page with Hourmere's mark and wordmark, light and dark
  themes, and English and Simplified Chinese language controls.
- A versioned REST API with OpenAPI types, remote MCP tools and an API-key command-line
  client for discovering configuration, finding slots and managing bookings. Optional MCP
  OAuth adds explicit organization consent and revocable connected apps.
- [API keys](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/api-keys.md)
  have one immutable scope. The web form defaults to `bookings`, with `read` for
  reporting and `full` for configuration changes. MCP lists tools allowed by the key.
  The creation screen shows the key once with REST and MCP examples.
  Replace and revoke a key to change scope.
- Independent Google Calendar connections with selected busy-time synchronization and
  owned-calendar booking writeback. Microsoft Calendar connections support busy-time
  synchronization and booking writeback.
- [CalDAV](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/caldav.md)
  adds busy-time sync and booking copies for iCloud, Fastmail, Nextcloud and generic
  HTTPS servers. Set `CALENDAR_ENCRYPTION_KEY` and run a worker. Only the owner can
  enter credentials in a browser session.
- A single host can add automatic Microsoft Teams meetings from their own browser
  session using a supported Microsoft 365 work or school calendar. Group seats
  share the occurrence's meeting.
- Calendar listings in the REST API include an additive, nullable `timeZone` field.
- The user's own `full` API keys can change their non-credential calendar settings and select
  their own authorized Zoom connection on event types they actually host, subject to the
  same organization permissions as browser sessions. Provider authorization and
  disconnect still require a browser session.
- Explicitly opted-in automatic Google Meet for individual, collective and round-robin
  bookings; automatic Zoom for personal and single-host team bookings. Durable meeting
  state, pinned organizers and safe retries preserve the same meeting through moves and
  cancellations. Zoom identity-only connections remain separate from meeting permission.
- Durable confirmation, reschedule, cancellation and reminder emails with calendar
  invitations; queued sign-in emails; optional signed organization booking webhooks with
  bounded retries; first-party daily booking activity reports without visitor tracking.
  Booking activity includes keyboard-navigable charts and exact daily counts in all
  six public languages.
- Event types can set the timing and recipients of up to five reminders and three
  follow-ups in the editor, REST, MCP and CLI. Self-hosted follow-ups allow plain-text
  host notes by default. Set `FOLLOW_UP_HOST_NOTES_ENABLED=false` to disable them.
- [SMS reminders](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/sms-provider.md)
  are off by default. Self-hosters can set `SMS_PROVIDER=twilio`, configure a sender
  and credentials, and supply an independent `SMS_HASH_KEY`. Sending requires event
  opt-in and invitee consent. Recipients can opt out.
- With `WEBHOOKS_ENABLED=true` (default off) and `WEBHOOK_ENCRYPTION_KEY`, owners
  and admins can manage [signed webhooks](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/webhooks.md)
  in Settings, REST, MCP and CLI. They can pause delivery, rotate secrets and check
  attempts and HTTP status without exposing payloads. The dashboard offers 24 hours
  of overlap by default or an immediate switch.
- The same webhook settings enable [Slack notifications](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/slack.md)
  to one channel per space, with event filters and a test message. The repository
  also includes a self-hosted n8n community node, a private Zapier app built from
  source and manual Make recipes.
- Inline and popup booking widgets with an explicit parent-origin allowlist, plus English
  and Simplified Chinese web interfaces. Embeds support colour scheme, accent, corner
  radius and font options. The `hourmere:booking-completed` event carries no booking
  details. `data-hourmere-height` and the JavaScript `height`
  option reserve an initial iframe height from 240 to 2000 px. Popups dim the backdrop,
  lock background scrolling and close on outside clicks while keeping clicks in the dialog's
  padding open; only one popup can be open at a time.
- The [dashboard can be installed](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/install-app.md)
  from supported browsers over HTTPS. The offline cache contains static files and
  an offline notice. Account data and booking actions require a connection.
- The [accessibility statement](https://github.com/hourmere/hourmere/blob/main/docs/accessibility/statement.md)
  describes tested interfaces, known limitations and checks still pending.
- Docker Compose self-hosting with PostgreSQL-backed jobs, optional separate web/worker
  processes, health checks, security headers, request limits and graceful shutdown.
- Support for installing a published GHCR release image with `docker-compose.image.yml`
  and `setup.sh --image`, selecting an exact version through `--version` or
  `HOURMERE_VERSION`. Setup reports the selected version and refuses a mismatch with the
  checked-out release tag; source builds remain available with `setup.sh --source`.

### Changed

- Cloud omits reschedule-request notes and cancellation reasons from mail to bookers
  and guests. Follow-up host notes stay off. The separate custom workflow email pilot
  (`CLOUD_WORKFLOW_TEMPLATES_ENABLED`) defaults off and requires approval for each
  Pro or Team space. Only bookers can
  receive custom messages, with unsubscribe and abuse reporting links. Sender health
  and abuse signals can suspend custom delivery. Self-hosted mail settings are unchanged.

- During a webhook signing-secret rotation grace period, `Webhook-Signature` may contain
  multiple comma-separated `v1=` entries. Update receivers that require exactly one entry,
  including older n8n and Zapier integrations, before choosing a grace period. REST, MCP and
  CLI rotations with an omitted duration or `gracePeriodHours: 0` switch immediately and keep
  sending a single signature. See the
  [webhook rotation guide](https://github.com/hourmere/hourmere/blob/main/docs/webhook-rotation.md).

### Deprecated

- The Zoom conflict code `zoom_refresh_in_progress` is deprecated in favor of the additive
  `errorAlias: "zoom_operation_busy"`. The original `error` code remains for all of
  `/api/v1`; it will not be renamed or removed within v1. New clients may use a documented
  alias when present and must retain support for the original code on older servers.

### Fixed

- Google Calendar stops retrying a removed calendar (`calendar_removed`) while other
  calendars continue syncing. A selected conflict calendar still blocks availability
  until deselected or restored by refreshing the list and syncing it again.

- Keep concurrent MCP OAuth organization selection and consent from exhausting the application database connection pool.

- The Better Auth family and schema CLI are at 1.7.25, including the 1.7.16 fixes for
  GHSA-9hm7-xhfp-cx58 (unverified OAuth email), GHSA-fvxx-76fc-893x (revoked
  cached sessions), GHSA-c85h-5mrr-mgx4 (padded organization owner roles),
  GHSA-fmh4-wcc4-5jm3 (organization invitations accepted by an unverified account)
  and GHSA-hwq2-v29r-p69r (email-change links after the address changes hands),
  including the other fixes in the November security release. Hourmere already
  required a verified email before accepting an invitation, so GHSA-fmh4 was blocked
  by its own check as well; change-email is not enabled, so GHSA-hwq2 does not apply. Google and Microsoft
  sign-in reject false email-verification claims, including the string `"false"`.
  The dependency update alone needs no database migration. Rebuild and restart all application roles;
  Hourmere uses PostgreSQL sessions without secondary storage or cookie caching.
  Social token/JWKS requests now reject redirects, and invalid MCP client-metadata
  responses fail with `invalid_client`. See the self-hosting upgrade notes.
- All-day Google events block their dates in each host's availability schedule zone,
  including collective and round-robin hosts, when the calendar uses another zone.
  Exclusive end dates and daylight-saving transitions are preserved; timed events remain
  absolute instants.
- Unknown `/.well-known/*` paths on application instances return a plain-text 404 instead
  of the web app.
- Email-sent and public booking success screens suggest checking spam or junk and adding
  the sender to contacts, in English and Simplified Chinese.
- Booking confirmations, management pages and calendar invitations explain that calendar
  responses do not cancel a booking. REQUEST emails put invitee guidance beside the
  cancellation links, direct guests to the booker or host, and give hosts a clear Hourmere
  cancellation instruction. Calendar descriptions contain no management secrets; existing
  organizer identities remain pinned. Operators without reply processing can monitor
  the organizer mailbox or forward responses for one fixed host.
- Booking emails localize subjects, bodies, dates and calendar summaries/descriptions
  in English, Simplified Chinese, German, French, Spanish and Brazilian Portuguese.
  Guests follow the booking language. Hosts use their profile language. Sign-in emails follow the requesting
  interface language. Calendar-decline footers appear on confirmations and reschedules
  only when a REQUEST invitation is included, and never on cancellations.
- Calendar and conference settings now translate integration errors and provider notices in
  English and Simplified Chinese. Calendar destinations require a profile, and a profile
  lookup failure leaves connected calendars usable with a retry hint. Calendar controls
  show each name once with clearer separation. Private booking links recover a concurrent
  host reschedule with one bounded read and keep the invitee's existing management access.
- Simplified Chinese public booking calendars keep date labels on one line and separate
  today's marker from the date at mobile and desktop widths.
- Booking email invitations align new calendar organizers with the configured sending
  mailbox, distinguish calendar acceptance from booking confirmation, and use calendar MIME
  alternatives with downloadable ICS copies. Hosts with pinned provider copies receive
  ordinary notifications; legacy meeting identities remain stable through updates/cancels.
  Host calendar summaries name the invitee, and an invalid Reply-To no longer blocks delivery.
- Separate-worker setup now uses `scripts/enable-worker.sh` (and
  `scripts/disable-worker.sh` to deselect it), preserving quoted `COMPOSE_FILE` values and
  the proxy overlay. Verify `docker compose config --services | grep -qx worker` and, for
  bundled HTTPS, `docker compose config --services | grep -qx proxy` before recreating a
  separate-worker stack. Ambiguous settings, YAML-style assignments and a leading UTF-8
  BOM are refused without changes; diagnostics explain how to repair old quoted suffixes.
  Appended settings preserve CRLF when the existing file uses it.
- Automatic Google Meet now imports the private calendar copy first and requests its
  conference through a separate conditional PATCH. Retries preserve the event and request
  identity, including recovery of legacy import-created pending requests.
- Exhausted automatic Meet polling reports `conference_pending_timeout`, distinct from
  transport/provider failures, and explains the safe host retry in both interface languages.

### Security

- Ordinary SSO linking leaves pending SCIM claims unchanged. In addition to invitation
  acceptance, existing members without owner or admin privileges can explicitly attach
  an eligible directory account. This requires SCIM, an owner-bound OIDC or SAML
  provider, a session started outside team SSO, mailbox and provider verification,
  and consent in the same browser. Owners can renew eligible expired claims.
- Public booking and sign-in email abuse is bounded by a chain-wide invitee reschedule cap
  (default 5), separate rolling recipient limits for booking and sign-in mail (each 5/hour
  and 20/day), and one instance-wide mail cap (100/hour with a 20% reserve shared by host
  and sign-in mail). Sign-in requests retain the same HTTP response when mail is suppressed.
  Suppressed mail is never retried; recipient counters use domain-separated HMAC-SHA-256
  hashes derived from `BETTER_AUTH_SECRET`, and ledger rows expire after two days.
  The cap does not restrict host moves. Invitees can still cancel before their
  cancellation deadline.
- Calendar, conference, sign-in and webhook credentials use separate protection domains;
  tokens and private booking management links are excluded from public catalogs and
  webhook snapshots. Optional provider integrations retain explicit ownership checks.
- Public booking and invitee-link writes have bounded inputs and per-address rate limits;
  authenticated REST APIs and MCP have bounded inputs and API-key rate limits, with
  per-consent limits for MCP OAuth; origin checks apply to cookie-authenticated writes and
  browser-originated MCP requests; calendar/conference provider authorization requires a
  same-origin session and is rate limited. Session-authenticated REST requests have no
  general rate limit. Optional embedding is disabled until exact origins are configured.
  See [SECURITY.md](https://github.com/hourmere/hourmere/blob/main/SECURITY.md) for reporting
  and supported-version policy.

### Known limitations

- Custom team roles are unavailable. `CUSTOM_ROLES_ENABLED` cannot enable them
  in production. Teams use the built-in owner, admin and member roles.
- [Paid bookings](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/payments.md)
  are off by default. For isolated self-hosted tests on eligible personal events,
  set `PAID_BOOKINGS_ENABLED=true` and `STRIPE_MODE=test`, verify the Stripe account
  and configure signed payment webhooks. Live checkout is unavailable.
- Turning off dashboard installation requires a source rebuild with
  `VITE_PWA_ENABLED=false`. Restarting a prebuilt image cannot change that setting.
- [Booking limits](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/booking-limits.md) apply per event type and actual host, across
  all meeting lengths. Organization-wide quotas and rolling windows are unavailable.
  Lowering a limit does not cancel existing bookings.
- Public booking and sign-in pages have no CAPTCHA. Ordinary booking invitee and guest
  addresses remain unverified. Public poll enrollment and booking waitlists require
  email verification. Email abuse budgets apply per instance/database; separate instances do not
  share limits.
- [Microsoft Calendar](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/microsoft-calendar.md)
  incrementally updates busy-time snapshots and creates new booking copies.
  It updates the original copy after rescheduling and removes it after cancellation.
  Microsoft sign-in and calendar connections have not had real-account acceptance.
  Real-tenant Teams and iCloud CalDAV acceptance are also pending.
- [Automatic Zoom](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/automatic-zoom.md)
  supports personal event types and individual team event types with one actual host;
  collective and round-robin event types are unsupported.
- [Multiple meeting lengths](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/multiple-durations.md) share one set of
  hosts, location and booking rules; per-length overrides are unavailable. Web rescheduling
  keeps the original length; changing it requires REST, MCP or CLI.
- [Calendar RSVP replies](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/notifications.md#email-headers-mime-and-replies)
  are off by default. Even with processing enabled, declining in a calendar does not cancel an Hourmere booking.
- PostgreSQL 18+ is required for `uuidv7()`; PgBouncer is unsupported. See
  [database requirements](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/configuration.md#server-and-database)
  and the upgrade notes below.
- Hourmere must be served at the root of its own host name (no path prefix) in every deployment.
  [Bundled Caddy](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/self-hosting.md#prepare-the-host)
  additionally requires ports 80/443, an HTTPS host name without a port, and an IPv4-only ingress network.
- [Rate limiting](https://github.com/hourmere/hourmere/blob/main/apps/server/src/rate-limit.ts)
  uses in-process memory at the transport layer, so multiple web replicas multiply the limits.
  Meeting polls and booking waitlists also enforce shared PostgreSQL budgets.
  Run a single web process; a separate worker is supported.
- [Public booking pages and emails](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/interface-languages.md)
  support English, Simplified Chinese, German, French, Spanish and Brazilian Portuguese. Account and sign-in interfaces
  support English and Simplified Chinese.
- Schema downgrade is not automatic. Some migrations are not rolling-upgrade safe: stop
  all old app and worker processes as required by the
  [migration notes](https://github.com/hourmere/hourmere/blob/main/docs/data-model.md#changing-the-schema)
  and [calendar-email upgrade notes](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/notifications.md#identity-and-recipients).

### Upgrade notes

These notes apply to existing installations of the development source tree. Back up the
full database (`auth`, `public` and `pgboss`), deployment configuration and original secrets
before upgrading. Review [self-hosting recovery guidance](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/self-hosting.md#back-up-and-restore);
schema downgrade is not automatic. Direct source deployments require Node.js 26.
Hourmere requires PostgreSQL 18+ because migrations use `uuidv7()`; the provided Compose
stack includes PostgreSQL 18.

- **Plan one coordinated upgrade.** Build first, back up, drain any calendar replies
  as described below and stop every old web, all-role and worker process before
  migrating. Restart all roles on matching code. Compatibility notes for individual
  migrations apply only to their immediate predecessors. They do not make the whole
  upgrade safe to roll out gradually.
- **Check the Cloud profile before starting.** For `HOURMERE_DEPLOYMENT=cloud`, set
  `CLOUD_DEFAULT_PLAN`, `SIGNUP=open` and `FOLLOW_UP_HOST_NOTES_ENABLED=false`.
  Follow the [Cloud startup checks](https://github.com/hourmere/hourmere/blob/main/docs/cloud-deployment.md#cloud-startup-checks).
  Assign plans to existing spaces explicitly after 0218. Record required embed sites
  before assignment and approve them per space after 0219. Apply 0222 with both
  host notes and `CLOUD_WORKFLOW_TEMPLATES_ENABLED` off. No pilot approvals are seeded.
- **Protect restored data.** Before testing deletion (0215–0217), mount a private,
  persistent `DELETION_EXCLUSION_DIRECTORY` outside database backups on workers
  and the recovery container. Set `ACCOUNT_DELETION_ENABLED=true` on web and worker
  with working mail in an isolated test. Keep production off pending acceptance.
  Once a request is live, turning
  it off stops recovery and purge without extending deadlines. Before restarting
  a restored backup, reconcile pending requests and [replay current exclusions](https://github.com/hourmere/hourmere/blob/main/docs/self-hosting.md#replay-deletion-exclusions)
  offline. For custom domains (0220–0221), also [invalidate restored approvals](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/self-hosting.md#restore-domain-state-before-startup)
  before serving traffic.
- **Drain calendar replies before migration 0223.** If processing is enabled, pause
  forwarding and let workers finish pending deliveries. Stop all old web and worker
  processes before upgrading. If also crossing 0214, hold mail at the adapter and
  disable ingress on all instances before that migration. Pre-0223 receipts lack an
  enablement generation and cannot be applied after upgrade. Restart all roles with
  matching settings before resuming forwarding. See the [upgrade procedure](https://github.com/hourmere/hourmere/blob/main/docs/calendar-replies.md#enablement-and-migration-0223).
  For self-hosted tests set `CALENDAR_REPLIES_ENABLED=true` with SMTP,
  `CALENDAR_REPLY_DOMAIN`, `CALENDAR_REPLY_INGRESS_SECRET` and
  `CALENDAR_REPLY_TRUSTED_AUTHSERV_ID`. Use a trusted signed inbound route such as
  the [reference Cloudflare Email Worker](https://github.com/hourmere/hourmere/blob/main/docs/calendar-replies.md#reference-cloudflare-email-worker).
  Leave `CALENDAR_REPLY_RSVP_TRUE` off. Cloud v1 rejects either flag set to true.
- **Review mail controls.** Migration 0211 adds transactional mail feedback.
  Set `MAIL_WEBHOOK_SECRET` on web and worker to apply signed ZeptoMail bounce and
  complaint reports. User-requested sign-in and SSO mailbox proofs remain available.
  A separate `MAIL_SUPPRESSION_ADMIN_TOKEN` allows operator review and removal.
  Workflow email also has hourly caps, `WORKFLOW_MAIL_MAX_PER_HOUR` (20) and
  `WORKFLOW_OWNER_MAIL_MAX_PER_HOUR` (5), within the shared mail budget.
- **Prepare SSO and SCIM.** Configure HTTPS, SMTP and a stable, independent 32-byte
  base64 `SSO_ENCRYPTION_KEY` before storing providers. Back up the key. Self-hosters
  can allow specific private provider hosts and ports with `SSO_PRIVATE_TARGETS`.
  Migrations 0207–0210 leave existing SCIM connections unbound and mark old sessions'
  sign-in source as unknown. Sign in again outside team SSO before attaching a
  directory account. Claims predating purpose tracking cannot use this flow.
- **Update webhook clients and workers.** Migration 0147 replaces the delivery
  uniqueness key from 0064 to include workflow runs. Old writers cannot use it.
  Apply 0206 before rotating with a grace period. Session writes to event types
  and webhooks require `X-Expected-Organization-Id`. Accept new event names in
  responses and subscribe explicitly to reschedule requests, expirations, no-show
  changes or `workflow.executed`.
- **Membership authorization snapshots (migration 0200).** PostgreSQL writes a snapshot
  on every membership insert or role update, including personal spaces and installations
  with custom roles disabled. Record team creation, member addition and role-change
  latency during the release rehearsal and monitor those paths after upgrade. See the
  [migration details](https://github.com/hourmere/hourmere/blob/main/docs/data-model.md#custom-role-storage).
- **Resolve case-insensitive team address collisions before migration 0194.** The
  migration stops if existing addresses differ only in case and reports the conflicting
  organization IDs. Check the database before upgrading and rename enough teams to make
  every address unique. The renamed teams' published links change. See the
  [team address preflight and recovery steps](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/self-hosting.md#resolve-team-address-collisions-migration-0194).
- **SSO audit actions (migration 0085) upgrade in place.** The migration extends
  0080's audit details check with allow-lists for SSO actions such as provider
  creation. It is safe to apply while the previous version
  is still running. Like 0080, the check is validated in the migration's transaction, so
  writes to `audit_events` wait while existing rows are checked. A journal row written
  outside the application with an SSO action whose new rule requires details, such as
  `sso_provider.created` with empty details, makes the migration fail with 23514 and change
  nothing; delete that row and apply again. See the
  [audit log](https://github.com/hourmere/hourmere/blob/main/docs/audit-log.md#sso-actions).
- **Audit event details (migration 0080) upgrade in place.** The migration replaces the
  audit journal's details check: the `events` value of a webhook or Slack destination event
  must now be an array of distinct event names from that destination's catalogue, at least
  one and at most the catalogue size. It is safe to apply while the previous version is
  still running, because that version records only such lists. The check is validated in
  the migration's transaction, so writes to `audit_events` wait while existing rows are
  checked: audited changes, including public bookings, pause for that scan, which grows with
  the journal (about 0.1 s for 200,000 rows on a development machine). If a journal row
  written outside the application holds another `events` value, the migration fails with
  SQLSTATE 23514 and changes nothing. The webhook table's own check is looser, so a stored
  event list edited outside the application (a repeated event, or a Slack destination
  holding the attendee no-show change) passes it; after the upgrade, every audited change to
  that webhook or Slack destination that keeps the stored list fails with 23514, including
  a Slack test message and the delivery worker's automatic pause after Slack answers 404 or
  410, which then leaves the destination active. Setting its events again through the API
  ends this. See the
  [audit event journal](https://github.com/hourmere/hourmere/blob/main/docs/audit-log.md#stable-actions-and-detail-allow-lists).
- **Audit actions follow-ups (migration 0078) upgrade in place.** The migration replaces
  the audit journal's details check so that attendee no-show changes can record the
  attendee ID and the new state, and Slack destination changes their subscribed events;
  SCIM provisioning token changes use the existing empty-details rule. It is safe to apply
  while the previous version is still running, because that version never records these
  actions. Apply it before starting the new version (automatic with `AUTO_MIGRATE=true`):
  until 0078 is applied, the new version's no-show marks and Slack destination changes,
  including the delivery worker's automatic pause after Slack answers 404 or 410, fail with
  SQLSTATE 23514 (`audit_events_details_check`) and change nothing. Replacing the check
  makes writes to `audit_events` wait while existing rows are validated; that time grows
  with the journal. See the
  [audit event journal](https://github.com/hourmere/hourmere/blob/main/docs/audit-log.md#stable-actions-and-detail-allow-lists).
- **Attendee no-show markers (migration 0070) upgrade in place.** The migration is safe to
  apply while the previous version is still running: it adds nullable attendee columns and
  only widens the webhook event checks, keeping the delivery uniqueness key from 0064. Apply
  it before starting the new version (automatic with `AUTO_MIGRATE=true`). Adding the
  checks takes an `ACCESS EXCLUSIVE` lock and scans the attendee, webhook and delivery
  tables; concurrent operations can pause until the migration transaction commits, with
  longer pauses on large tables. See the
  [data model](https://github.com/hourmere/hourmere/blob/main/docs/data-model.md#private-attendee-no-show-markers).
- **Audit event journal (migration 0067) upgrades in place.** The migration adds the
  `audit_events` table and its indexes; earlier changes are not backfilled. It is safe to
  apply while the previous version is still running, because that version neither reads
  nor writes the table. Old processes keep working, but the changes they make are not
  recorded, so stop every old `web`, `all` and `worker` process during the rollout to keep
  the journal complete. Apply the migration before starting the new version (automatic with
  `AUTO_MIGRATE=true`): without the table, every change the new version records, including
  public bookings, fails with SQLSTATE 42P01, because a failed audit write aborts its
  change. For access and retention, see the
  [audit event journal](https://github.com/hourmere/hourmere/blob/main/docs/audit-log.md).
- **Coordinate the reschedule-request upgrade (migration 0064).** Stop every old web/all
  and worker process before applying the migration, then restart every role with the new
  code. The webhook delivery uniqueness constraint changes to include the request identity;
  old booking writers cannot use it after migration. Do not run mixed application versions.
- **Upgrade booking readers and writers together.** Group seats and shared resources
  (0059, 0061), imports (0060), payment holds (0065) and Slack destinations (0068)
  change how existing tables are read, even when new features are unused. Update
  clients that validate `Booking.source` to accept `import` and respect the read-only
  management policy. Preserve `WEBHOOK_ENCRYPTION_KEY` for Slack URLs too.
- **Review existing event settings.** Migration 0049 preserves the 24-hour reminder
  and schedules no historical follow-ups. Waitlists start off (0051). Old processes
  cannot handle waitlist cleanup, follow-up notes (0052) or multiple locations (0056).
  Weekly and monthly limits (0057) and invitee deadlines (0089) start unset.
- **Stop all old key readers and writers before 0048.** Old versions treat scoped keys
  as full access. Existing keys and native creation requests that omit scope retain
  `full`. Malformed or non-object metadata blocks migration. Review the affected
  metadata before retrying. See [API key upgrades](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/api-keys.md#upgrade-safely).
- **Review invitation delivery.** Migration 0042 marks unexpired pending invitations
  `legacy_delivery_unknown` without resending. Check delivery status before resending.
  App invitations have per-inviter and per-team limits. Migration 0045 records the
  administrator authorizing each send. Migration 0192 separates SCIM
  attribution and budgets. Stop old senders before upgrading.
- **Coordinate the mail-budget upgrade (migration 0040).** Build the new application,
  stop every old `web`, `all` and `worker` process, including any on other hosts, then
  start all roles with the upgraded code: build → stop app (and any separate worker) → up.
  With Compose, run `docker compose build`, `docker compose stop app`,
  `docker compose stop worker` if configured, then `./scripts/compose-up.sh -d --wait`.
  Migration `0040_notification_mail_limits.sql` is schema-compatible with mixed old/new
  processes during the switch: old inserts default to `outcome = 'sent'` and NULL
  `suppression_reason`, and old reads filter `outcome = 'sent'`. Old workers nevertheless
  send without being counted or enforcing the budgets, so do not leave them running.
  Keep PostgreSQL running; with `AUTO_MIGRATE=true`, the first new process applies the
  migration on startup. Its unchanged backfill uses legacy unkeyed hashes: those rows count
  toward the instance cap, but not the new HMAC recipient windows. Any gap lasts at most
  24 hours, and old ledger rows are purged after two days; deleted identities cannot be
  recovered. Rotating `BETTER_AUTH_SECRET` also resets recipient counters while preserving
  the instance count. See [email abuse controls](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/notifications.md#email-abuse-controls).
- **Rebuild Google busy snapshots for all-day dates.** Stop all old web/all/worker
  processes, including workers on other hosts, before applying
  `0039_calendar_busy_all_day_dates.sql`, then restart every role with the upgraded code.
  Without a snapshot version bump, an old web process would skip the new date rows and
  offer slots on all-day busy days, while an old worker would rewrite the old
  calendar-zone ranges. Snapshot version 2 makes both mixed-version directions fail
  closed: old web processes reject new snapshots, and new code rejects and rebuilds
  version 1 snapshots written by old workers. Stop all old processes so that the new
  snapshots can remain usable; this is not a rolling upgrade. The migration clears the
  sync cursor and last successful sync
  time for every Google calendar, including unselected calendars, while retaining busy
  rows, timed intervals, bookings and settings. Old instant ranges cannot unambiguously
  recover the original all-day dates. The next sync fetches a complete snapshot and
  atomically replaces the old busy rows. Until that sync succeeds, an affected host's
  personal or collective availability returns `calendar_sync_unavailable`. Round-robin
  pools omit affected hosts and continue if another host offers a fresh slot; if no
  slots remain and any host has unavailable sync state, they return the same error.
  Run workers and allow the sync to finish, or use **Sync now**. See [Google busy-time synchronization](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/google-calendar.md#busy-time-and-recurring-event-synchronization).
- **Restart web and worker processes together for localized sign-in mail.** Stop all
  old web/all/worker processes and restart every role with the upgraded code. New sign-in
  outbox payloads include `language`; an old worker rejects that unknown field and
  discards the email instead of delivering it. Updated workers accept additive outbox
  metadata and fall back to English for unsupported languages, but cannot change the
  behavior of an old worker that is still running.
- **Coordinate the calendar-email upgrade.** Stop all old web/all/worker processes before
  applying `0038_booking_ical_identity.sql`, including processes on other hosts, then restart
  every role with the new code. This upgrade does not support rolling deployment.
  Existing roots retain their original organizer and UID. By default, new roots pin
  the sending mailbox from `MAIL_FROM`. Previously changed/deleted organizer identities
  without a saved snapshot cannot be recovered. Keep `MAIL_FROM` stable for future updates;
  a changed sender is declared with SENT-BY, which some clients ignore. `MAIL_FROM` must be
  one bare mailbox or `Display name <mailbox>` (quote names containing commas); lists,
  groups, comments, quoted local parts and address-literal domains are unsupported and now
  fail startup with a value-free error. Arbitrary ordinary domains and IDN domains work.
  Do not use a Gmail or Google Workspace address, or any address registered as a Google
  account: Gmail may treat it as a Google organizer (unconfirmed). The sending mailbox must
  receive mail, because calendar RSVP replies go to it; a no-reply address that rejects mail
  bounces them.
  By default, monitor the sending mailbox for unsolicited responses. Enabling reply
  processing uses dedicated organizer aliases for eligible new bookings only. Keep
  existing mailboxes and routes working for earlier invitations.
  Calendar declines do not cancel bookings. Some clients show only the calendar card;
  open the original confirmation body to access management links. See
  [calendar invitations](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/notifications.md#calendar-invitations).
- **Guests require renewed host opt-in.** Migration
  `0015_guest_email_controls.sql` adds `allow_guests=false` to **all existing event types**
  as well as defaulting new types to false. Hosts must re-enable **Allow invitees to add
  guests** where wanted. New bookings with guests otherwise fail with
  `guests_not_allowed`. Existing attendees, their updates and successful booking replays
  are preserved.
- **Keep encryption keys independent and stable.** `CALENDAR_ENCRYPTION_KEY` must differ
  from `WEBHOOK_ENCRYPTION_KEY` and `BETTER_AUTH_SECRET`; reused keys now prevent startup.
  Rotating the calendar key makes stored calendar tokens undecryptable: affected accounts
  must reconnect. `CONFERENCE_ENCRYPTION_KEY` must also differ from the auth, calendar and
  webhook keys; changing it makes saved Zoom credentials unreadable. Changing
  `WEBHOOK_ENCRYPTION_KEY` makes stored webhook signing secrets undecryptable; deliveries
  fail with `secret_unavailable`. Back up the original keys rather than replacing them
  during an upgrade. Keep `BETTER_AUTH_SECRET` stable too: it protects sign-in OAuth
  tokens, queued sign-in links and enabled MCP signing keys. Starting with a different
  secret can clear waitlist contacts and revoke their links even if startup then fails
  because poll voters, mailbox counters or Cloud host-mail records still use the old key.
- **Review proxy and integration settings.** Use `./scripts/compose-up.sh` to pick up
  changes to the mounted Caddyfile. The standard proxy defaults to `app:3000`.
  Set `APP_UPSTREAM` to a unique host and port on shared Docker networks.
  `CALDAV_ALLOWED_ORIGINS` permits additional HTTPS credential destinations for
  generic CalDAV. `CALDAV_PRIVATE_TARGETS` controls private addresses separately.
  Set `ZOOM_WEBHOOK_SECRET_TOKEN` to process signed Zoom app removals.
  `PRIVACY_POLICY_URL` and `TERMS_URL` add the operator's own legal links.
- **Compose now forwards `AUTO_MIGRATE`, defaulting to `true`.** An existing `.env` entry
  of `AUTO_MIGRATE=false` now takes effect in the app and inherited worker. Configuration
  accepts only lowercase `true` or `false`; previously ignored values such as `0`, `no`
  or `False` now fail startup. With `false`, run `npm run db:migrate` against the deployment
  database before starting the new version; it applies application migrations and
  pg-boss's own schema migration. The server still requires database access at startup.
  Connect directly to PostgreSQL: the sign-up check requires preserved `options` startup
  settings (`hourmere.*` and `search_path`), and PgBouncer is unsupported. Use read
  committed isolation for application connections. The meeting-poll key check
  requires it at startup, even though first-user registration also accepts serializable.
- **Move old worker edits to the tracked overlay before pulling.** If you uncommented the
  old worker block, `git pull --ff-only` refuses to overwrite the edited
  `docker-compose.yml`. Run `./scripts/enable-worker.sh` if available. On an older checkout,
  first replace or add the entire `.env` line with
  `COMPOSE_FILE='docker-compose.yml:docker-compose.worker.yml'`, or
  `COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml:docker-compose.worker.yml'`
  for bundled HTTPS; keep custom overlays inside the quotes. Then restore the tracked
  Compose file and pull. Run `./scripts/enable-worker.sh` and verify
  `docker compose config --services | grep -qx worker` and, for bundled HTTPS,
  `docker compose config --services | grep -qx proxy` succeed before recreating the
  stack. Restoring without selecting the overlay leaves the old worker container orphaned
  on the old image and the app possibly web-only. See the
  [worker upgrade steps](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/self-hosting.md#upgrade-and-roll-back).
- **Stop every old role before a column drop.** Migration 0037 is the first column drop;
  old app and worker binaries still write its removed `retry_conference` flag. Stop all
  old web/all/worker processes before the new app or a manual migration runs, including
  separately managed workers. Single-container `./scripts/compose-up.sh -d --build --wait` already
  stops the old app before starting its replacement; separate workers need an explicit
  stop. Restart every role on the upgraded code. Future removals use two phases: release N
  stops writing the column, and release N+1 drops it. Column drops (with or without the
  `COLUMN` keyword), table drops and column renames require an upgrade-note sidecar,
  checked by the migration policy test. See the labelled single-container and
  separate-worker upgrade sequences in the self-hosting guide.
- **Sign-in ID tokens are discarded.** Migration `0031_discard_sign_in_id_tokens.sql`
  clears existing `auth.account."idToken"` values, and account create/update hooks keep
  them NULL. Google sign-in also discards refresh tokens on account creation and
  update. Retained OAuth tokens stay encrypted. Calendar connections and MCP grants
  are independent.
- **Unused Better Auth account endpoints are disabled.** `/api/auth/account-info`,
  `/api/auth/get-access-token`, `/api/auth/refresh-token`, `/api/auth/link-social` and
  `/api/auth/list-accounts` now return HTTP 404, including for signed-in sessions and with
  MCP OAuth enabled. Social sign-in and its callbacks continue to work. Integrations must
  use Hourmere's separate calendar/conference connection flows.
- **MCP OAuth is optional.** `MCP_OAUTH_ENABLED` defaults to `false`; API keys continue
  working. To enable connectors, set it identically on web and worker processes and use
  HTTPS outside loopback development. Grants authorize MCP tools only, not REST account
  or settings access. Connected apps manages revocation. Offline access has an absolute
  30-day consent lifetime; expired connections must reconnect. Workers clean up unused
  dynamic registrations after 24 hours without consent or at least 90 days without use.
- **Registration invitations no longer delegate authority.** Migration
  `0012_invited_signup.sql` lets a pending, unexpired team invitation admit its exact email
  address under `SIGNUP=closed` or `first-user`. If upgrading from before 0012, revoke any
  unwanted pending invitations before upgrading. Migration
  `0027_nontransitive_invited_signup.sql` restricts that exception to invitations whose
  inviter has a currently allowed email domain or is the earliest remaining auth user,
  applying the current domain allowlist to existing invitations too. Migration 0046
  also requires the original inviter to remain a team member. If they leave, a current
  owner or admin must cancel the pending invitation and issue a fresh one. Creating a team or
  accepting an invitation gives no right to admit further accounts. Existing users can
  still sign in.
  Google/Microsoft sign-in requires verified email; Microsoft registrations need the
  documented verified-email claims or email-link sign-in. Proving a formerly unverified
  address revokes its old API keys, sessions and linked sign-in accounts (migrations
  0004/0005).
- **Web-only deployments need workers for sign-in mail too.** Migration 0014 introduces
  an encrypted, expiring sign-in outbox. Requests queue mail before a worker checks current
  registration eligibility; no running worker means no sign-in or booking mail. Configure
  SMTP before public use, keep web/worker versions and secrets aligned, and allow at least
  35 seconds for container shutdown.
- **Review public addresses and clients.** Signed-in pages are under `/app`; personal
  booking pages remain at `/{handle}/{slug}` and team pages at `/team/{teamSlug}/{slug}`.
  Check legacy addresses before upgrading. A personal `route` handle keeps routing
  forms off. The series management page takes precedence at `/series/manage` even
  when new series are off. Rename any conflicting event and share its new address.
  New writes reject reserved names. Keep booking management secrets in the URL
  fragment. Send one API header, `X-Manage-Token` for a booking or
  `X-Series-Manage-Token` for a series capability. API/MCP validation rejects
  unknown fields and malformed text; clients must follow the current OpenAPI/tool schema.
- **HTTPS enables a one-year HSTS policy by default.** For an HTTPS `PUBLIC_URL` on a DNS
  hostname other than `localhost` or a `.localhost` subdomain, responses send
  `Strict-Transport-Security: max-age=31536000`. IP literals are excluded. Review TLS and
  hostname configuration before upgrading; `HSTS_MAX_AGE=0` clears a previous policy.
- **Team routing needs deliberate activation and original hosts.** Migration 0020 leaves
  legacy round-robin pools inactive; a normal save or `isActive` toggle does not activate
  them. Hosts use current default schedules. Rescheduling preserves original required
  hosts (and the original round-robin winner); a departed, deleted or unverified required
  host prevents moving the booking, while cancellation remains available. Migration 0019
  backfills only host identities still present at upgrade time; previously deleted hosts
  cannot be reconstructed.
- **Automatic meetings remain explicit opt-ins.** `GOOGLE_MEET_ENABLED` and
  `ZOOM_MEETINGS_ENABLED` default to `false`; existing passive Meet/Zoom locations are not
  converted. Migration 0021 initializes `calendars.supports_google_meet=false` for existing
  calendars: refresh the connected account's calendar list before enabling automatic Meet.
  Calendar synchronization may need renewed consent for older list-only Google
  connections, followed by explicit conflict-calendar and write-destination selection.
  Zoom migration 0025 preserves connected identity credentials but rejects unfinished v1
  authorization attempts without redeeming their codes: restart those attempts. Existing
  pre-0023 Meet roots retain their documented legacy organizer behavior; new roots pin
  invitation identity and ordinary calendar-copy targets at creation.
- **Review legacy Meet requests and terminal PATCH errors.** Migration 0036 leaves existing
  conference PATCH markers empty: pending import-created requests receive one automatic
  same-UUID PATCH and a fresh bounded polling budget; failed rows need the pinned host's
  explicit retry. Google may ignore the duplicate UUID. Exhausted pending requests now
  report `conference_pending_timeout`; host retry retains the UUID and polls the known
  event again, without repeating an acknowledged PATCH. A request that stays pending needs
  the [quiesced operator repair](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/google-calendar.md#automatic-meet-projection)
  before deliberate UUID rotation; no host/CLI force-create path is added. Migration 0037
  adds the timeout classification and drops the unused database `retry_conference` flag;
  the public retry endpoint, MCP tool and CLI command remain available. Existing error
  codes and terminal rows are preserved, not reclassified or requeued.
  Stop old web/all/worker processes before applying 0037: old binaries still write the
  removed column. Resume every role with the upgraded code.
  A Google HTTP 400 from PATCH on a known event, including conference creation, rescheduling
  and cancellation, intentionally becomes terminal `invalid_response` rather than retryable
  `provider_unavailable`: Google's [error guidance](https://developers.google.com/workspace/calendar/api/guides/errors#400_bad_request)
  identifies 400 as a permanent request error. Fix the request/integration before explicit
  retry; the known event is retained and a replacement import is never authorized.
- **Optional integrations and attribution need explicit configuration.** Embedding stays
  disabled until `EMBED_ALLOWED_ORIGINS` lists exact allowed origins. Booking webhooks
  default off (`WEBHOOKS_ENABLED=false`) and do not backfill past booking changes when
  enabled. Self-hosted booking and confirmation pages retain Hourmere attribution. Set
  `HOSTED_SIGNUP_URL` to the desired hosted sign-up destination (default
  `https://hourmere.com`), separately from the instance's `PUBLIC_URL`.
- **Inspect terminal delivery failures after upgrading.** Conference notification
  migration 0024 gives each row one initial attempt plus twelve retries; old rows preserve
  due times and delivery flags and receive one finite post-upgrade budget. Migration 0026
  distinguishes obsolete notices as skipped, with `delivered=false`. Webhook migration
  0028 supports interrupted/lost-job reconciliation within finite retry accounting.
  Repair the delivery cause before deliberately retrying exhausted work; queued jobs do
  not authorize unlimited sends or replacement meetings. See
  [notification diagnostics](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/notifications.md#conference-outbox-delivery-budget) and
  [webhook operations](https://github.com/hourmere/hourmere/blob/main/apps/site/src/content/docs/docs/webhooks.md).
