# Hourmere
Open-source scheduling for people and AI agents. Self-host from source. Hourmere Cloud is in an invitation-only preview.

## Features

- [Group events](https://hourmere.com/docs/group-events) with independent seats and a private host attendee list through the dashboard, REST, MCP and CLI.

- Private [per-attendee no-show marking](https://hourmere.com/docs/no-shows) through the dashboard, REST, MCP and CLI.
- Personal and team booking pages, including [collective meetings](https://hourmere.com/docs/collective-scheduling)
  and [round-robin scheduling](https://hourmere.com/docs/round-robin-scheduling).
- [Recurring bookings](https://hourmere.com/docs/recurring-bookings) for 2–12 appointments.
  New series and previews are off by default (`RECURRING_BOOKINGS_ENABLED=false`).
  Existing series remain manageable when the setting is off.
- [Google Calendar](https://hourmere.com/docs/google-calendar) busy-time sync and booking writeback.
  Sync stops retrying a removed calendar. If it still blocks conflict checks, deselect it
  or restore access, refresh the calendar list and sync again.
- [Microsoft Calendar](https://hourmere.com/docs/microsoft-calendar) busy-time conflict checks and booking writeback.
- [REST](https://hourmere.com/docs/rest), [MCP](https://hourmere.com/docs/mcp) and
  [CLI](https://hourmere.com/docs/cli) access for agents and scripts.
- [Booking waitlists](https://hourmere.com/docs/booking-waitlist) for fully booked
  one-on-one single-host types; everyone eligible can be notified, with no reservation.
- [CSV booking exports](https://hourmere.com/docs/booking-export) for personal owners and
  team administrators, with bounded streaming and spreadsheet formula protection.
- [Booking emails](https://hourmere.com/docs/notifications), optional signed
  [webhooks](https://hourmere.com/docs/webhooks), [Slack notifications](https://hourmere.com/docs/slack) and first-party [booking activity](https://hourmere.com/docs/analytics).
- A source-built [Zapier app](https://hourmere.com/docs/zapier) for booking automation,
  available as a private integration until published.
- An [n8n community node](https://hourmere.com/docs/n8n) with booking actions
  and signed triggers for self-hosted n8n.

## Repository layout

| Path | What it is |
|---|---|
| `apps/server` | API server (Hono). Serves the built web app in production. |
| `apps/web` | Web app (React + Vite). Talks to the server only through the public API. |
| `apps/site` | Website for hourmere.com (Astro + Starlight): homepage, legal pages, docs. Static; not part of the Docker image. |
| `packages/core` | Scheduling logic with no I/O or framework code, such as the availability engine and its opt-in [explanations](docs/availability-explanations.md). |
| `packages/db` | Database access (Kysely) and SQL migrations in `packages/db/migrations`. |
| `packages/scheduling` | Service layer shared by the REST API and the MCP server: reads and writes the database, enforces permissions, throws `DomainError`. |
| `packages/auth` | Sign-in (Better Auth: email links, Google, Microsoft), sessions, organizations, API keys. |
| `packages/calendars` | Separate calendar connections, encrypted credentials, busy-time sync and booking writeback. See [Google Calendar](https://hourmere.com/docs/google-calendar) and [Microsoft Calendar](https://hourmere.com/docs/microsoft-calendar). |
| `packages/conferences` | Independent Zoom connections and single-host automatic meetings; see [automatic Zoom](https://hourmere.com/docs/automatic-zoom), separate from sign-in. |
| `packages/mail` | Outgoing email: SMTP, or the server log when SMTP is not configured; booking email templates and calendar invitations. |
| `packages/jobs` | Background jobs on Postgres (pg-boss): typed job definitions, enqueueing inside a transaction, workers. |
| `packages/webhooks` | Signed organization booking webhooks and encrypted Slack destinations, transactional delivery and bounded retries. See [webhooks](https://hourmere.com/docs/webhooks). |
| `packages/outbound` | Shared outbound destination policy: special-use address checks, operator private targets, URL syntax, DNS answer validation and pinned connections with TLS hostname verification. Webhooks and CalDAV use it. SSO uses its profile for domain-proof TXT queries, OIDC provider requests and SAML metadata URL imports. |
| `packages/notifications` | Durable booking and sign-in email delivery, retries and the encrypted credential outbox. See [notifications](https://hourmere.com/docs/notifications). |
| `packages/workflows` | Booking workflow definitions and execution. Workflows are enabled by default. The operator can pause them with `WORKFLOWS_ENABLED=false`. See the [operating guide](docs/workflows.md#operating-guide). |
| `tools/api-types` | Generates the web app's API types from the server's OpenAPI document (`npm run api:types`). |
| `tools/cli` | API-key command-line client using the existing MCP tools (`npm run --silent cli -- --help`). See [CLI](https://hourmere.com/docs/cli). |
| `tools/n8n-nodes-hourmere` | Self-hosted n8n community node with its own npm lockfile and install, outside the root workspaces; installed separately and excluded from the Docker image. See [n8n](https://hourmere.com/docs/n8n). |
| `tools/zapier-hourmere` | Private Zapier Platform CLI app with its own npm lockfile and install, outside the root workspaces; deployed separately and excluded from the Docker image. See [Zapier](https://hourmere.com/docs/zapier). |

[CalDAV connections](https://hourmere.com/docs/caldav) are available on the Calendars
page with iCloud, Fastmail, Nextcloud and generic HTTPS presets, busy-time sync and
booking writes. Credential entry requires the owner’s browser session; MCP, CLI and
API keys cannot submit provider passwords. Tests with a real iCloud account and
a Nextcloud server passed; Fastmail is untested with a real account. Cross-origin iCloud
discovery and private servers remain subject to the documented limits.

## Development

Requires Node.js 26 and Docker.

```sh
cp .env.example .env   # set BETTER_AUTH_SECRET, e.g. `openssl rand -base64 32`
npm install --ignore-scripts
npm run db:up      # Postgres on localhost:5432
npm run dev        # API on :3000, web app on http://localhost:5173
```

Use `--ignore-scripts` when installing repository dependencies, as CI and Docker do.
The n8n community node is a standalone package with its own lockfile; root installs,
builds and tests do not install or load its development toolchain. See
[`tools/n8n-nodes-hourmere/README.md`](tools/n8n-nodes-hourmere/README.md) for its separate
installation and checks.

Without `SMTP_URL`, sign-in links are printed in the `npm run dev` output instead of being emailed.
In development anyone may sign up unless `SIGNUP` or `SIGNUP_ALLOWED_DOMAINS` is set (see Self-hosting).

Open the app at http://localhost:5173. Vite serves it and proxies `/api/` and `/sign-in/confirm` (the server's page for emailed sign-in links) to the API server (on `PORT` from the environment or `.env`, default 3000), so the browser talks to one origin, as in production. To run the two separately, start the API with sign-in links and cookies pointing at Vite (and open sign-up, as `npm run dev` does), then Vite:

```sh
PUBLIC_URL=http://localhost:5173 SIGNUP=open npm run dev --workspace @hourmere/server
npm run dev --workspace @hourmere/web
```

Signed-in pages live under `/app` (`/app/event-types`, `/app/availability`, `/app/bookings`, `/app/api-keys`, `/app/settings`); `/sign-in` stays at the top level, and the rest of the root is for public booking pages (`/{handle}/{slug}` for personal types and
`/team/{teamSlug}/{slug}` for individual, collective and activated round-robin team types). After signing in, people only return to pages under `/app`.

Use **Personal settings** (`/app/settings`) for your profile, display name, email and
**Create team**. Under **Profile**, choose your [time format and first day of the week](docs/time-preferences.md).

In a team space, open **Team members** (`/app/team/members`) to see who has joined,
manage invitations or leave the team. **Team settings** (`/app/team/settings`) contains
team details, branding and integrations. Expand **Enterprise sign-in and provisioning**
for SSO and SCIM. It opens automatically for a configured team or a direct link to the
section. In a personal space, branding and integrations stay in **Personal settings**.

Listed public event pages include [booking-link preview images](docs/og-images.md) for chat and social sharing.

See the [public booking week-view design evaluation](docs/booking-week-view.md)
for a proposed alternate layout and its implementation estimate.

Public meeting-poll pages live at `/poll` and `/poll/voter`, with private credentials
in URL fragments and POST bodies. They support verification, voting and read-only closed
ballots without login. Personal event owners and current team owners or admins can
create and manage polls in the [host dashboard](https://hourmere.com/docs/meeting-polls)
or through [REST, MCP and CLI](docs/meeting-polls-api.md).
See the [voter guide](https://hourmere.com/docs/meeting-poll-voting) for
recovery, withdrawal, reminder opt-out and privacy.

One-time booking links open `/book/{token}`. They offer the usual booking form,
including editable invitee prefill, and are consumed only when a booking commits.
Every unavailable link shows the same neutral page. These links cannot be embedded;
their pages and API responses send no referrer and are not cached. Create, list and
revoke them in the event editor, REST, MCP or CLI; the full URL is shown only in the
creation response. See [one-time booking links](https://hourmere.com/docs/one-time-links)
for permissions, replay handling and limits.

Saving an event type opens its saved version's **View and share** actions. Open the public
booking page or copy its full link there; unsaved address changes cannot be copied as a
published link. When setup or enablement needs attention, the panel links to the relevant
settings. When you create a team round-robin pool in the web editor, a preselected
checkbox requests activation immediately after creation. Clear it to activate later.
Existing pools still require explicit activation. See [event settings](https://hourmere.com/docs/event-types).

On installations that opt in, see [Connect a custom booking domain](https://hourmere.com/docs/custom-domain-setup)
for DNS setup, status checks and switching back to main. [连接自定义预约域名](https://hourmere.com/docs/custom-domain-setup#简体中文)

When the operator enables `SLOT_SNIPPETS_ENABLED` (off by default), saved event views
let personal owners and team owners/admins pick 1–10 open alternatives for one meeting
length and copy a plain-text or rich-text email snippet. The picker checks ordinary
public availability again before every copy; no time is reserved. Hidden event links
can be forwarded. Enable this setting only after public direct-slot booking pages are
deployed on the same instance. Email language and display zone affect labels only;
the booking page keeps the invitee’s own preferences.
Agents can generate the same text/HTML with `POST /api/v1/open-time-snippets`, MCP
`generate_open_time_snippet` or CLI `open-time-snippet --json`. A `read` key suffices
with owner/admin permission. The [email sharing guide](docs/open-time-snippets.md)
covers the picker, taken-time fallback and examples for each interface.
**Availability → Troubleshoot availability** explains, for one event type and day, which
times can be booked and why the others cannot (working hours, buffers, limits, busy calendars
and more). Agents get the same answer from `GET /api/v1/event-types/{id}/availability-troubleshooting`,
MCP `troubleshoot_availability` or CLI `troubleshoot-availability` (`full` key, owner/admin only);
see [Troubleshoot availability](https://hourmere.com/docs/availability-troubleshooting).

The web app only uses the public API (`/api/v1/*` and Better Auth's `/api/auth/*`). Its types for `/api/v1` are generated from the server's OpenAPI document: after changing a route, run `npm run api:types` (no database needed) and commit `apps/web/src/api/schema.d.ts`; CI fails if it is out of date.

Other commands: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run db:migrate`, `npm run db:down`, `npm run api:types`.

The website runs on its own: `npm run dev --workspace @hourmere/site` (http://localhost:4321). `npm run build` writes it to `apps/site/dist`. A small Cloudflare Worker handles the Hourmere Cloud waitlist and serves the static assets on hourmere.com and www.hourmere.com (config in `apps/site/wrangler.jsonc`). The D1 database already exists. See [website operations](docs/website.md) for local D1/form testing and the migration the lead must apply before running `npm run deploy --workspace @hourmere/site` in the Cobaltmere Cloudflare account.

The privacy policy's effective and last-updated dates and the terms' effective date share
`LEGAL_PUBLICATION_DATE` in `apps/site/src/data/legal.ts`, currently `2026-10-22`.
Keep that date on later deployments, including documentation and homepage changes; change it
only when publishing revised legal text. A placeholder or invalid date stops the site build.
Environment variables cannot override the source date. CI builds the site using the committed
date.

## Self-hosting

The Starlight documentation includes a [self-hosting guide](https://hourmere.com/docs/self-hosting),
[configuration reference](https://hourmere.com/docs/configuration),
and [REST](https://hourmere.com/docs/rest) / [MCP](https://hourmere.com/docs/mcp) quickstarts.

Requires Git, OpenSSL, Docker Engine and Docker Compose 2.24.4 or newer. Point your hostname
at the host with an A record only and allow TCP 80/443 and UDP 443 (plus SSH) before using automatic HTTPS:

```sh
git clone https://github.com/hourmere/hourmere.git
cd hourmere
./scripts/setup.sh --source
./scripts/compose-up.sh -d --build --wait
curl --retry 20 --retry-delay 3 --retry-all-errors --fail https://hourmere.example.com/api/health
```

Accept `proxy`, enter your HTTPS origin (replace `hourmere.example.com` with your hostname),
and configure SMTP and its sender. Setup generates separate secrets directly into a mode
`600` `.env`, refuses to overwrite an existing file, and selects the optional Caddy override.
Caddy obtains/renews TLS certificates; only TCP 80/443 and UDP 443 are published, and the app trusts only
the proxy's dedicated address for forwarded client IPs. If its network overlaps an existing
network or another instance, change `PROXY_SUBNET`, `PROXY_IP` and `PROXY_DYNAMIC_RANGE` together
in `.env` before starting. **No prebuilt public image is
published yet**; Compose builds the checked-out source. Application and job migrations run
automatically (`AUTO_MIGRATE=true`). Open `/sign-in` and claim the first account immediately;
`SIGNUP=first-user` restricts later registration as described below.

Use `./scripts/compose-up.sh` for starts and upgrades. It hashes the selected host file (normally `Caddyfile`)
on each run and makes Compose recreate only the proxy when that content changes, including
operator edits. This briefly interrupts HTTPS while Caddy restarts. Edit the selected file
in the repository root and retain its global log filter that removes request URIs and request/response
headers. Review upstream changes alongside customizations before starting the new revision.
Direct `docker compose up` bypasses this digest update.

**Custom booking domains are off by default.** Keep `CUSTOM_DOMAINS_ENABLED=false`
in production, including Cloud v1. For an [isolated rehearsal](https://hourmere.com/docs/self-hosting#custom-booking-domains),
append `docker-compose.custom-domains.yml` to the bundled HTTPS selection. It mounts
`Caddyfile.custom-domains` and keeps TLS approval private. HAProxy limits incoming
handshakes on TCP 443, forwards TCP 80 and disables the UDP path. Preserve both
Caddy volumes and back up both Caddyfiles and `haproxy.custom-domains.cfg`.

**自定义预约域名默认关闭。** 生产环境（含 Cloud v1）请保持 `CUSTOM_DOMAINS_ENABLED=false`。
仅在[隔离演练](https://hourmere.com/docs/self-hosting#custom-booking-domains)中，
将 `docker-compose.custom-domains.yml` 追加到内置 HTTPS 配置末尾。
启动脚本会计算 `Caddyfile.custom-domains` 和 `haproxy.custom-domains.cfg` 的摘要。
HAProxy 仅开放 TCP 80/443，在 TLS 审批前限制握手，关闭 UDP 入口。请勿公开 TLS 审批端口，
切换前备份三个配置文件并保留 Caddy 的两个数据卷。

Select `plain` for an existing proxy or an explicitly acknowledged private loopback trial.
It keeps the app on `127.0.0.1:3000` and PostgreSQL unpublished. For your own proxy, set its
exact address as the app sees it in `TRUSTED_PROXIES` and preserve Host/forwarded headers;
see the [self-hosting guide](https://hourmere.com/docs/self-hosting) for the complete
TLS, backup/restore, upgrade and host-hardening procedures. The default app also runs
background jobs; to split them after setup, run:

```sh
(
  unset COMPOSE_FILE &&
  ./scripts/enable-worker.sh &&
  compose_services=$(docker compose config --services) &&
  { printf '%s\n' "$compose_services" | grep -qx worker ||
    { echo "Worker service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  { printf '%s\n' "$compose_services" | grep -qx proxy ||
    { echo "Proxy service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  ./scripts/compose-up.sh -d --build --wait
)
```

For plain mode, remove both lines of the proxy verification (the `grep -qx proxy` line
and its following failure-message line) before pasting the block.

The helper safely updates `COMPOSE_FILE`
in the private `.env`, preserving the proxy selection. The tracked overlay automatically
selects `web` for the app and `worker` for the separate worker, using the same image and
secrets.
The block unsets a shell-exported `COMPOSE_FILE` only inside its subshell; unset it
separately before standalone Compose commands so they read `.env` too.
The `.env` backup preserves this choice, and upgrades need no tracked Compose edits.
Give containers at least 35 seconds to stop.

Before upgrading, take a full backup, including the host `Caddyfile` with any operator
customizations, and record the current branch name or tag alongside
the backup's saved commit. Migration 0194 stops if existing team addresses collide when
compared case-insensitively. Check for collisions before upgrading and change the affected
addresses on the old version. The renamed teams' published links change. If startup
already stopped at migration 0194, stop the app and any worker and follow the
[team address preflight and recovery steps](https://hourmere.com/docs/self-hosting#resolve-team-address-collisions-migration-0194).

A checkout-only rollback with
`git checkout <previous branch or tag>` is safe if a guard, `docker compose pull` or
`docker compose stop` fails before the new-version `docker compose up` command runs.
If you need to roll back after attempting that `up`, follow
[Back up and restore](https://hourmere.com/docs/self-hosting#back-up-and-restore) even if startup
fails. A new app or worker may already have applied migrations; old code against the new
schema is unsafe. In the supplied Compose files, `AUTO_MIGRATE=true` runs application
and pg-boss migrations at process startup for every role (`all`, `web` and `worker`),
not during `pull` or `stop`; there is no separate migrate service. A separately started
new-version worker, `npm run db:migrate` or a custom migration job can migrate earlier;
if any has started, use backup/restore for rollback even before this Compose `up`.
For a failed main-tracking pull, the backup's saved commit identifies
the exact pre-upgrade revision: `git pull` advances `main`, so its branch name alone does
not undo the update. If rollback leaves a pre-1.0 `main`-tracking checkout detached, run
`git switch main` before the next upgrade so `git pull --ff-only` works.

Git does not undo `enable-worker.sh`'s private `.env` edit. Before checking out the prior
revision, restore only the pre-upgrade `COMPOSE_FILE` assignment from the saved private
`.env` (remove the assignment if it was absent), preserving the proxy/custom overlays
and other current settings. See the [guarded upgrade procedures](https://hourmere.com/docs/self-hosting#upgrade-and-roll-back).

For a pre-start failure, if the app or worker was already stopped (including a partial
`stop` failure), bring the old version back with the block below after restoring that
selection. Replace `PREVIOUS_BRANCH_OR_TAG` with the recorded name. If no service was
stopped, run the same block: checkout can replace the host Caddyfile while the running
proxy still holds its old inode. The block uses the existing old application image;
do not add `--build` or pull an application image during this recovery.

```sh
(
  git checkout "PREVIOUS_BRANCH_OR_TAG" &&
  unset COMPOSE_FILE &&
  compose_services=$(docker compose config --services) &&
  docker compose up -d --wait app db &&
  if printf '%s\n' "$compose_services" | grep -qx worker; then
    docker compose up -d --wait --no-deps worker
  fi &&
  docker compose up -d --wait --force-recreate --no-deps proxy
)
```

Starting app/database and the selected worker explicitly leaves the proxy untouched
until the final command, avoiding a second HTTPS interruption. Named certificate and
data volumes are preserved. The final command also works when the previous revision
lacks the helper; it briefly restarts the proxy so it binds the prior revision's actual `Caddyfile`. For plain mode,
omit that command and remove the preceding `&&`. Full restore must restore the backed-up
host `Caddyfile` before creating the proxy, as shown in the self-hosting guide.

When upgrading from an older release, compare `sha256sum Caddyfile` with
`docker compose exec -T proxy sha256sum /etc/caddy/Caddyfile` (use `shasum -a 256 Caddyfile`
on macOS). If the hashes differ, run
`docker compose up -d --wait --force-recreate --no-deps proxy`, then compare again.

Self-hosted installations retain small public attribution and booking-confirmation links to the
hosted service. `HOSTED_SIGNUP_URL` sets their destination (default `https://hourmere.com`);
there is no setting to hide them.

`HOURMERE_DEPLOYMENT` defaults to `self-hosted`, which ignores stored plans. Cloud
operators must set `cloud` consistently on web and worker processes and select
`CLOUD_DEFAULT_PLAN` for new spaces. Review the [Cloud startup checks](docs/cloud-deployment.md)
and assign existing spaces before opening access. [Organization entitlements](docs/entitlements.md)
cover feature discovery, downgrades and the shared API and MCP request budget.

Set `PRIVACY_POLICY_URL` and `TERMS_URL` to your operator's absolute HTTP(S) legal-page
URLs to display them in the app. Both default to empty, which hides the corresponding
link; self-hosted installations do not inherit Hourmere Cloud's policies. The hosted
instance must explicitly set `https://hourmere.com/privacy` and `https://hourmere.com/terms`.

Team owners and admins can configure [collective meetings](https://hourmere.com/docs/collective-scheduling)
with two to eight required hosts, or [round-robin pools](https://hourmere.com/docs/round-robin-scheduling)
with one to eight hosts and explicit activation.

Routing forms are on by default, including when `ROUTING_FORMS_ENABLED` is unset or
empty. To turn them off, set `ROUTING_FORMS_ENABLED=false` in `.env` and recreate
the server container with `./scripts/compose-up.sh -d --wait`. See
[routing forms](https://hourmere.com/docs/routing-forms) for setup and what to do
if a legacy personal `route` handle keeps routing off.

Website widgets support inline and popup booking; see [embedding](https://hourmere.com/docs/embedding) for the
explicit parent-origin allow list, integration snippets and privacy contract.
Self-hosting uses the instance list. Cloud spaces with an assigned plan start with
no approved origins. Owners and admins can approve origins within the operator's limits.

Responses carry security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` (except explicitly approved dedicated embed pages),
a `Referrer-Policy`, and on pages a Content-Security-Policy that lets only Hourmere's own
scripts, styles and requests run. When `PUBLIC_URL` is https, browsers are also told to use
only https for that host, for a year (`HSTS_MAX_AGE`). Clients that send too slowly are
disconnected: 20 s to send a request's headers and 60 s for the whole request
(`HTTP_HEADERS_TIMEOUT`, `HTTP_REQUEST_TIMEOUT`). Idle connections stay open for 125 s
(`HTTP_KEEP_ALIVE_TIMEOUT`): keep it above your reverse proxy's idle timeout for connections to
the app, or the proxy may reuse a connection the app has just closed and answer 502. The
default is above the usual ones: nginx's upstream keepalive and AWS ALB 60 s, Traefik 90 s,
Caddy 120 s.
CSV exports reserve at most two database connections per server process by default.
`BOOKING_EXPORT_MAX_CONCURRENT` accepts 1–8 (empty means unset; invalid values prevent startup); keep this below
the database pool capacity, with headroom for ordinary traffic. Excess requests fail
before acquiring a connection with HTTP 409 `export_busy`. Each stream closes after
30 seconds without reader progress, or after five minutes overall. Each user may run only one export per process across personal and team spaces
(`409 export_user_in_progress`). The user and process caps are not cluster-wide. These limits apply
in addition to the one-export-per-organization database lease.


People sign in with a link sent by email (no passwords), or with Google or Microsoft once their
client ids are set in `.env`. Accounts are only created for email addresses the provider
confirms: for Microsoft, add the optional ID token claims `verified_primary_email` and
`verified_secondary_email` in the Entra app registration (Token configuration), or Microsoft
users get `EMAIL_NOT_VERIFIED` and have to use an email link. Until `SMTP_URL` and `MAIL_FROM` are set, the server prints each
sign-in link to its log (`docker compose logs app`), so you can sign in right after the first
start. Anyone who can read that log can sign in as anyone: configure SMTP before inviting
anyone else, and always on a hosted or internet-facing instance. The setup script requires
SMTP for public deployment; empty SMTP is accepted only for an explicitly acknowledged
private loopback trial.

[Account and team deletion](https://hourmere.com/docs/account-deletion) is off by default
(`ACCOUNT_DELETION_ENABLED=false`). When enabled, verified users can request account
deletion in **Personal settings**. Only an owner can request team deletion. Access stops immediately.
Cancellation must finish before 28 days elapse and cannot restore cancelled meetings.
Review [purge deadlines and recovery](docs/deletion-operator.md) before enabling it.

`SIGNUP` decides who may create an account. It does not restrict existing users. With
`first-user` (the default), the first person to sign in gets an account, and after that only
addresses in `SIGNUP_ALLOWED_DOMAINS` (comma-separated email domains, e.g.
`example.com,example.org`; exact match, so list subdomains separately). So sign in right
after the first start: the first account should be yours. `closed` allows those domains and
the invitation exception below. With an empty domain list, only invitations from the first
user admit new accounts, so bootstrap an empty instance in `first-user` mode or through an
administrator before using `closed`. `open` lets anyone who can reach the instance sign up.
A pending, unexpired team invitation allows its exact email address in either restricted
mode only if the inviter's current email domain is allowed or the inviter is the instance's
first user (the earliest remaining auth user by creation time, with user id breaking ties).
The original inviter must also still belong to the invitation's team; demotion while
remaining a member preserves this eligibility. A void invitation grants no account or
sign-in email to an otherwise ineligible address.
Invitation-based registration is non-transitive: an invitee outside the allowed domains
cannot admit another address by creating a team and inviting it. Team creation and invitation
acceptance grant no registration authority. These rules apply to existing invitations too,
using the current domain allowlist. Sign-up still requires proving that email address;
joining the team requires accepting the invitation separately. Expired, canceled or already
accepted invitations do not allow new accounts. A new
address that may not sign up gets no sign-in email, and the request is answered the same way
as for any other address. Every request queues an encrypted, short-lived email job before eligibility is checked by
a worker; the request does not wait for SMTP or check whether the address has an account.
Workers make at most four delivery attempts and discard expired links. Request a new link
if delivery fails. In web-only mode, a separate worker
is required for sign-in emails as well as booking notifications. Failures appear in the log
without the recipient or link.

Team invitation links open `/app/join?invitationId=<uuid>`. Sign in with the exact email
address that received the invitation; email-link and enabled social sign-in return to that
page. Signing in does not join the team: review the team and signed-in account, then choose **Join team**.
After joining, the event types page confirms the team name and links to your default
availability. Dismiss this one-time notice, navigate away or reload to clear it.
If you used a different account, **Change account** signs you out while keeping the invitation
for your next sign-in. Invitation details remain restricted to the verified recipient.
An existing member can open the team without accepting again.
If the original inviter leaves or is removed from the team, their pending invitations are
no longer valid. Ask a current team owner/admin for a new invitation; those old links cannot
be accepted or resent, and recipient invitation discovery omits them. An inviter's demotion
while remaining a member does not invalidate links.

The space menu, at the top of the sidebar or at the top right on a phone, switches between **Personal** and your member organizations
and shows your role in the current space. Switching asks before discarding unsaved changes
and starts the page over in the selected space. A failed switch keeps the current page;
returning to personal after team access or active context changes shows a notice. Switching
the web app does not change an API key's organization or an existing MCP OAuth grant.

**Team members** lists joined members by name and role with pagination.
Changing a role, removing a member or leaving the team opens a dialog to review
the impact or any blockers. Cancel to return to the button that opened it.
Owners and admins also see a separate paged section of pending invitations and their
mail submission status. Mail server acceptance does not confirm inbox receipt;
pending invitations never count as members or hosts. Owners/admins can resend or cancel each
pending invitation, and select expired invitations to atomically cancel the old invitation
and send a new invitation with a new link under the acting admin, without a duplicate pending
row. Cancellation never removes a member who has already joined.
Invitations from someone who no longer belongs to the team show **No longer valid**;
cancel the old invitation and use the invite form to send a fresh invitation in your own name.
The expired-row replacement action cannot reuse these invitations.
Owners can promote members to admins or return admins to member access after reviewing
the permission change. Only owners manage admins. The ordinary role picker blocks owner
assignment and demotion, and a team must always retain at least one owner. The separate
[ownership transfer](docs/team-ownership-transfer.md) requires both parties to verify and
is off by default.
See the [proposed custom roles design](docs/custom-roles.md) for the permission catalogue
and compatibility plan.

Member rows show shared configuration and cached calendar health checks, without
promising available times. Owners and admins see only coarse states for other members,
including whether they have selected a conflict calendar or connected a conference account;
ordinary members see their own readiness. Providers, calendar and connection IDs, account
counts, private calendar names, account emails, events and busy times are excluded. Your own
row links to schedule, calendar and conference settings and refreshes when you return. Your
personal default schedule is reused across every team you belong to; an external calendar
is optional for basic bookings.

The team event host editor shows the same coarse checks for selected hosts. Your own setup
links open your settings; other hosts' setup links open the members page with guidance to
ask the member to make private changes. Owners and admins can open a member's hosted
team event types from that member's row, including dormant round-robin pool candidates.

The database enforces the sign-up rules too, using settings the app passes in the `options`
startup parameter when it connects (`search_path` and `hourmere.*`), and it needs read
committed isolation (Postgres's default) or serializable. Connect the app to Postgres
directly, as the compose file does; connection poolers such as PgBouncer are not supported,
since they do not pass custom startup settings like `hourmere.*` on to Postgres. The app reads
the settings back at startup and refuses to start if they are missing.

That check looks at one connection, once, at startup: a pooler slipped in later at the same
address would turn the database's check off without notice (the app's own check still
applies). It also means the app needs the database at startup even with `AUTO_MIGRATE=false`;
if the database is down, the app exits and compose restarts it.

Sign-in links open a page with a "Sign in to Hourmere" button, and only pressing it signs
in: email security scanners that open every link (such as Microsoft Safe Links) would
otherwise use up the one-time link before the person clicks it.

Agents use API keys (`hm_…`) sent as `Authorization: Bearer <key>`. Create them on the web
app's API keys page (`/app/api-keys`), or with Better Auth's endpoints while signed in (`POST
/api/auth/api-key/create`, `GET /api/auth/api-key/list`, `POST /api/auth/api-key/delete`). The API is described at
`/api/v1/openapi.json`; its conventions are in [API conventions](https://hourmere.com/docs/api-conventions).
The same keys connect MCP clients such as Claude Code to the remote MCP server at `/mcp`; see
[MCP](https://hourmere.com/docs/mcp).
Choose **Bookings** (the web default) for an AI booking agent, **Read** for
analytics/reporting, or **Full account access** when you need configuration writes. Existing
keys retain `full` access. A key's scope cannot change: create a replacement, verify it, then
revoke the old key. See [API key scopes](https://hourmere.com/docs/api-keys) for the generated
operation table and the required stop-before-upgrade procedure.

For terminal scripts, the dependency-free [CLI](https://hourmere.com/docs/cli) supports configuration discovery,
slots, booking, host history, rescheduling and cancellation with the same API key.

Personal and single-host team event types can enable a booking waitlist in the event editor.
Invitees join for an unavailable date or period and confirm their email before receiving
availability notifications. Eligible invitees are notified together, subject to mail limits;
nothing is reserved and the first successful ordinary booking wins. Waitlists use the default
meeting length. Hosts can view and remove their event's entries; team contacts are restricted
to owners/admins. REST, MCP and CLI provide the same settings, list and removal operations.

[Departure booking handoff](https://hourmere.com/docs/booking-handoffs) lets a team owner or
administrator propose a replacement for an eligible future appointment when its host leaves.
The booker and every guest must accept the same version. The feature is off by default.
After test-environment acceptance, set `DEPARTURE_HANDOFFS_ENABLED=true` on both the web and
worker processes and recreate them together. See the [operator guide](docs/member-departure-handoff.md#operator-rollout-and-retention).

Configure event-type reminders and follow-ups through REST, MCP
`set_event_type_notifications` or CLI `set-event-notifications` with `full` scope.
Follow-up rules may carry bounded plain-text host notes. These are sent from the instance's
mail domain to unverified invitee addresses; operators can disable writes and sending of
notes with `FOLLOW_UP_HOST_NOTES_ENABLED=false` (self-hosting default: `true`). Configure
web and worker identically. Cloud startup requires an explicit `false`.
Cloud also omits reschedule-request notes and cancellation reasons from email to bookers
and guests. See [notification settings and host-note policy](https://hourmere.com/docs/notifications#configure-reminders-and-follow-ups).

Cloud operators should also leave `CLOUD_WORKFLOW_TEMPLATES_ENABLED=false`. This
separate pilot setting allows approved Pro and Team spaces to save and preview
booker-only workflow email. Eligible deliveries require a dedicated sender, signed
feedback and visible unsubscribe and report links. Abuse or sender health problems
can suspend custom mail. Self-hosted workflow
templates continue to follow the host-notes setting. See the
[deployment guide](docs/cloud-deployment.md#workflow-template-editor).

Organization owners can view first-party [booking activity](https://hourmere.com/docs/analytics) at
`/app/analytics`: daily creations, reschedules and actual cancellations, without visitor
tracking or attendee details.

## Integrations

Optional [independent Zoom account connections](https://hourmere.com/docs/zoom-connections)
provide a separate minimum-scope identity foundation. Explicit opt-in [automatic Zoom](https://hourmere.com/docs/automatic-zoom) supports personal and single-host team
bookings with durable reconciliation, same-meeting rescheduling and cancellation, ready-only
invitations and an optional ordinary Google calendar copy. Zoom is not a sign-in provider. See the
[Zoom account guide](https://hourmere.com/docs/zoom-connections) before configuring a real client.

Optional [automatic Google Meet](https://hourmere.com/docs/automatic-google-meet) creates one conference per explicitly opted-in individual, collective or round-robin booking, with durable pending/failure state and final invitations held until its link is ready.

## Known limitations

- Paid bookings are off by default. Self-hosters can enable Stripe test-mode Checkout on
  eligible personal events. Live checkout is pending rollout acceptance and payment-reference
  cleanup. [Paid bookings](https://hourmere.com/docs/payments).

- [Microsoft Calendar](https://hourmere.com/docs/microsoft-calendar#known-limitations) supports
  Outlook booking writeback and automatic Teams meetings for single-host event types.
  Real-tenant Teams acceptance is pending.

- Organization single sign-on is on by default for both OIDC and SAML, including upgrades
  with unset or empty settings. Teams configure a provider and enable enforcement separately.
  Turn off either protocol with `SSO_OIDC_ENABLED=false` or `SSO_SAML_ENABLED=false`.
  Use `true` to enable a protocol explicitly. Invalid settings prevent startup. Before saving
  provider configuration, set and back up a stable, independent 32-byte base64
  `SSO_ENCRYPTION_KEY`. Turning a protocol off stops its sign-in, linking and new
  configuration, and suspends its existing browser proofs and delegations. Stored team
  requirements still apply. Recovery and trust-reducing operations keep their normal
  authorization. See the [single sign-on guide](https://hourmere.com/docs/sso) and
  [self-hosting recovery drill](https://hourmere.com/docs/self-hosting#sso-backup-and-recovery-drill).

- Prebuilt image installs have no runtime PWA off switch. Setting `VITE_PWA_ENABLED=false`
  and restarting cannot change a compiled image. Disabling installation requires a source
  rebuild and redeployment, including removal of the image overlay and release-version
  setting; see [the conversion instructions](https://hourmere.com/docs/self-hosting#turn-off-app-installation).

Organization owners and team admins can store a logo and primary colour through settings,
REST, MCP and CLI. [Branding settings](https://hourmere.com/docs/branding) include safe image
uploads and accessible light/dark colours on public pages and embeds, plus inline logos
and brand colours in booking email HTML. Email clients may override colours or hide images.

See the [consolidated limitations](https://hourmere.com/docs#known-limitations)
and linked operating guides before deploying:

- The [n8n community node](https://hourmere.com/docs/n8n) supports self-hosted installations.
  It is ineligible for n8n Cloud verification while it is AGPL-3.0-only and ships Simplified
  Chinese parameter translations. n8n requires an MIT license and an English-only node
  interface and documentation for verified nodes.
  [n8n verification guidelines](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/verification-guidelines.md),
  [n8n submission requirements](https://docs.n8n.io/connect/create-nodes/deploy-your-node/submit-community-nodes.md).
- [Zapier](https://hourmere.com/docs/zapier) is not yet published in the Zapier directory.
  Self-hosters can deploy the source as a private integration using their own Zapier account.
- [Signed booking webhooks](https://hourmere.com/docs/webhooks) use the endpoint list for
  lookup. To verify a receiver, trigger a subscribed booking event and inspect delivery history.
- [Booking limits](https://hourmere.com/docs/booking-limits) apply per event type and actual host, across
  all meeting lengths. Organization-wide quotas and rolling windows are unavailable.
  Lowering a limit does not cancel existing bookings.
- Public booking and sign-in pages have no CAPTCHA; ordinary booking invitee and guest
  addresses remain unverified.
  [Email abuse limits](https://hourmere.com/docs/notifications#email-abuse-controls) apply per
  instance/database; separate instances do not share budgets. Public meeting-poll
  enrollment verifies mailbox possession.
- [Meeting polls](https://hourmere.com/docs/meeting-polls) support one confirmed booking per
  poll. Group event types and one-time booking links are unsupported. Terminal polls are
  kept until explicit poll, linked-booking or organization deletion.
- Microsoft Calendar incrementally updates busy-time snapshots and creates new booking copies.
  It updates the original copy after rescheduling and removes it after cancellation.
  Microsoft sign-in and calendar connections have not had real-account acceptance.
- Automatic Zoom supports personal event types and individual team event types with one
  actual host; collective and round-robin event types are unsupported.
- [Meeting location choices](https://hourmere.com/docs/location-choices) support up to five distinct kinds
  in the editor, REST, MCP and CLI. Rescheduling preserves the original choice.
- [Multiple meeting lengths](https://hourmere.com/docs/multiple-durations) share one set of
  hosts, location and booking rules; per-length overrides are unavailable. Web rescheduling
  keeps the original length; changing it requires REST, MCP or CLI.
- [Calendar RSVP replies](docs/calendar-replies.md) are off by default. With
  `CALENDAR_REPLIES_ENABLED=true` and a trusted inbound route, current hosts can see
  replies to eligible new invitations. Even then, declining in a calendar does not cancel a booking.
  Gmail responses were recorded in tests with real clients. Apple Calendar replies are
  ignored and Outlook has not been tested. Invitations still use `RSVP=FALSE`. Cloud v1
  rejects either reply flag set to true.
- PostgreSQL 18+ is required; PgBouncer is unsupported.
- Hourmere must be served at the root of its own host name (no path prefix) in every deployment.
  Bundled Caddy additionally requires ports 80/443, an HTTPS host name without a port,
  and an IPv4-only ingress network.
- Rate limiting uses in-process memory at the transport layer; multiple web replicas multiply the limits.
  Booking waitlists enforce additional durable admission budgets across replicas. Meeting
  polls also share PostgreSQL request budgets across web replicas and REST/MCP. Run a
  single web process; a separate worker is supported.
- [Public booking pages and emails](https://hourmere.com/docs/interface-languages) support English,
  Simplified Chinese, German, French, Spanish and Brazilian Portuguese. Account and sign-in interfaces support English and
  Simplified Chinese. Missing translations fall back to English; dates follow the active locale.
- No automatic schema downgrade; some migrations require stopping all old app and worker
  processes. Review the [migration notes](docs/data-model.md#changing-the-schema).

## Contributing

Bug reports and ideas are welcome in [GitHub Issues](https://github.com/hourmere/hourmere/issues),
as are pull requests. [CONTRIBUTING.md](CONTRIBUTING.md) covers
setup, checks, conventions and the DCO sign-off; everyone follows the
[code of conduct](CODE_OF_CONDUCT.md).

## Security

Report vulnerabilities privately through the repository's
[Security tab](https://github.com/hourmere/hourmere/security) or to
[security@hourmere.com](mailto:security@hourmere.com), not in a public issue. See [SECURITY.md](SECURITY.md).

## License

[AGPL-3.0](LICENSE)
