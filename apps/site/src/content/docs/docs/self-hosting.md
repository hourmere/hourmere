---
title: Self-hosting
description: Deploy and operate Hourmere with Docker Compose and optional automatic HTTPS.
---

## Prepare the host

Use Git, OpenSSL, curl, Docker Engine and Docker Compose **2.24.4 or newer** on Linux.
The production setup targets Ubuntu 24.04 LTS, x86_64, with 2 vCPU and 4 GB RAM. Compose
builds the application from source: **no prebuilt public image is published yet**. The
release workflow is being prepared separately. Allow disk space for the source, image
builds, PostgreSQL data and backups. Choose a dedicated deployment directory and volumes.

For the bundled HTTPS proxy, point your hostname's DNS A record at the VPS, for example
`hourmere.example.com`. **Publish only an A record with the bundled configuration.** Its
ingress network is IPv4-only: IPv6 connections can arrive through Docker's userland proxy
with the bridge gateway as their source, putting all IPv6 visitors in one rate-limit bucket.
Do not publish AAAA merely because the host has IPv6. Supporting it requires a custom
ingress network with `enable_ipv6`, a fixed Caddy IPv6 address, and both exact Caddy
addresses in the app's `TRUSTED_PROXIES` override, followed by independent IPv6 client-IP
rate-limit testing. Make TCP ports 80 and 443 and UDP 443 (HTTP/3) reachable;
keep SSH available on TCP 22. PostgreSQL and the application port must stay private.

## First start with automatic HTTPS

Run this sequence from a directory where you want the checkout:

```sh
git clone https://github.com/hourmere/hourmere.git
cd hourmere
./scripts/setup.sh --source
./scripts/compose-up.sh -d --build --wait
curl --retry 20 --retry-delay 3 --retry-all-errors --fail https://hourmere.example.com/api/health
```

In setup, accept the default `proxy` mode, explicitly enter your exact HTTPS origin (the example is
`https://hourmere.example.com`), then enter your SMTP URL and sender. Use your own hostname in
all commands. Every deployment must serve Hourmere at the root of its own host name,
without a path prefix. The bundled proxy additionally requires an HTTPS host name without
a port. Use a sender your SMTP provider accepts, for example
`Hourmere <bookings@example.com>`. `smtp://…:587` requires STARTTLS; `smtps://…:465` uses TLS
from the start. Percent-encode special characters in SMTP credentials. Setup hides SMTP
input on a terminal, and quotes values for Compose.

By default, `MAIL_FROM` becomes the organizer for new calendar invitations. Do not use a Gmail or
Google Workspace address, or any address registered as a Google account: Gmail may treat it
as a Google organizer (unconfirmed). Use a mailbox that can receive mail, and monitor or
forward it: calendar RSVP replies go there regardless of Reply-To, and a no-reply address
that rejects mail bounces them. `RSVP=FALSE` does not stop Gmail from sending calendar
responses. Replies to this mailbox do not automatically notify the host. A decline never
cancels a booking. Use Cancel booking in Hourmere or the original email's cancellation link. See
[Handle calendar replies](#handle-calendar-replies) for the operator procedure.

For missing sign-in mail or spam placement, follow
[email troubleshooting](/docs/troubleshooting#sign-in-emails-do-not-arrive-or-go-to-spam).

The script copies `.env.example`, generates independent `POSTGRES_PASSWORD` and
`BETTER_AUTH_SECRET` values with `openssl rand -base64 32`, and writes `.env` with mode
`600`. It never prints the secrets or overwrites an existing `.env`. Keep this file private
and out of Git; do not paste a rendered `docker compose config` into an issue. To change an
existing deployment, edit its `.env` rather than rerunning setup. The development example
`DATABASE_URL` is omitted: Compose supplies its own container database URL and password.

Setup selects both Compose files using
`COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml'`, persists
`COMPOSE_PROJECT_NAME=hourmere`, and sets `SIGNUP=first-user`
and `AUTO_MIGRATE=true`. `./scripts/compose-up.sh` then builds the checked-out application,
starts PostgreSQL 18, and applies application and job migrations before serving requests.
`--wait` waits for the app and database health checks; the curl command also checks the
public TLS/proxy path. A health response checks the process/database, not SMTP delivery or
external calendar access. For an independent installation, choose a unique lowercase project
name before setup, for example `COMPOSE_PROJECT_NAME=hourmere-staging ./scripts/setup.sh --source`.
Run every later Compose command from that checkout so it reads the persisted project and
file selection. Avoid exporting a conflicting `COMPOSE_PROJECT_NAME` or `COMPOSE_FILE` in
your shell, which would override `.env`.

Open `https://hourmere.example.com/sign-in` and sign in immediately with your own email. There
is no separate sign-up page and no initial password: proving an eligible email address
creates the account. The first account belongs to whoever completes sign-in first, so
claim it before sharing the instance. Verify the email arrives and its confirmation button
signs you in before inviting others. Email links require pressing that button, so mail
scanners do not consume them merely by opening the URL.

With `SIGNUP=first-user`, after the first account, new addresses need an email domain in
`SIGNUP_ALLOWED_DOMAINS` or the invitation exception below. Existing accounts can always
sign in. `SIGNUP=closed` still allows the listed domains. In either restricted mode, a
pending, unexpired team invitation admits its exact email address only if the inviter's
current email domain is in the allowlist or the inviter is the first user: the earliest
remaining auth user by creation time, with user id breaking ties. The current allowlist
applies to existing invitations too. The inviter must also still belong to the invitation's
team; demotion while retaining membership preserves eligibility. Otherwise the invitation
grants no registration exception or sign-in email to an ineligible address.
Registration authority is non-transitive: an invitee outside those domains cannot admit
another address by creating a team and inviting it;
neither team creation nor invitation acceptance grants that authority. Invitees must still
prove email ownership and accept the invitation separately to join the team.
With `closed` and an empty domain list, only invitations from the first user admit new
accounts, so bootstrap an empty instance in `first-user` mode or through an administrator
before using `closed`. `SIGNUP=open` permits anyone who can reach the app and cannot be
combined with a domain list.

In the app, set a profile handle and time zone, create working hours, then create an active
event type. Its public booking page is `/{handle}/{slug}`. Configure calendars explicitly
through [Google Calendar](/docs/google-calendar), then use the [REST](/docs/rest) or
[MCP](/docs/mcp) guides for agent access. Test one booking before inviting others.

## Turn off app installation

App installation and the static offline shell are enabled by default. To disable them,
set `VITE_PWA_ENABLED=false` in the repository-root `.env`, then rebuild and redeploy your
source installation:

```sh
./scripts/compose-up.sh -d --build --wait
```

Compose passes this setting to the Docker build as `VITE_PWA_ENABLED`; `.env` stays outside
the image build context. A shell-exported value overrides `.env`, so remove any conflicting
export before building. Empty or omitted means the current default (`true`); only `true`
and `false` are otherwise accepted. Invalid values fail the build with an error naming the
setting. Leave the example value empty if the installation should follow future defaults.

Direct web builds also read the root `.env`. To override it for one build, use
`VITE_PWA_ENABLED=false npm run build --workspace @hourmere/web`, then deploy that output.
A direct image build requires `docker build --build-arg VITE_PWA_ENABLED=false -t hourmere:local .`,
then deployment of that image. A prebuilt image's setting is fixed at build time; changing
only its runtime environment cannot disable PWA support. There is no runtime off switch
for image installs. `docker-compose.image.yml` pins the published image, ignores
`APP_IMAGE`, and disables builds, so tagging a replacement `hourmere:local` or adding
`--build` while keeping that overlay does not replace the served app.

To convert an existing image install, first follow the backup and version-selection steps
in [upgrade and roll back](#upgrade-and-roll-back), retaining the source checkout matching
the deployed release. Before editing `.env`, set the shell's `HOURMERE_VERSION` to the
exact version of the currently running image (without the tag's leading `v`) and verify
that the checkout is at that release tag:

```sh
test "$(git describe --tags --exact-match --match 'v[0-9]*')" = "v$HOURMERE_VERSION" ||
  { echo 'Stop: the checkout is not at the running release tag.' >&2; false; }
```

Stop if the check fails: older code must not run against a newer database schema.
After the check succeeds, in your existing private `.env`, remove only
`docker-compose.image.yml` from `COMPOSE_FILE`, preserving the base file, proxy, worker
and any custom overlays. Unset `HOURMERE_VERSION` in both `.env` and the shell so a
separate worker also uses the local image; clear any shell-exported `COMPOSE_FILE` so
Compose reads the edited list. Set `VITE_PWA_ENABLED=false`, then use the source rebuild
command above to deploy all roles. Do not rerun `setup.sh --source` over an existing
installation: setup refuses to overwrite `.env`. Retain your secrets, project name and
volumes, and use the documented backup/restore procedure if a deployment fails.

The disabled build stops registering workers but keeps `/app/sw.js` available as a minimal
retirement worker. Existing clients receive it at their next online worker update check:
it activates, deletes only Hourmere app-shell caches and unregisters itself, without
intercepting requests or forcing a page reload. Browser update timing varies; offline
clients cannot receive it until they reconnect. Keep serving this worker for returning
clients instead of deleting the endpoint. Already open pages may remain controlled until
they close or reload. The change does not delete cookies or remove installed icons; users
can uninstall those through the browser or operating system. Set the value back to `true`
or empty and rebuild/redeploy to enable installation again. See the
[install guide](/docs/install-app) for device sign-in limitations and offline behavior.

## Google sign-in and calendar publishing

To add the **Continue with Google** button, follow the
[step-by-step client setup](/docs/configuration#sign-in-with-google). Sign-in requests only
`openid`, `email` and `profile`; connecting Google Calendar requires its own OAuth client
and consent.

External Google projects in **Testing** issue non-basic calendar refresh tokens that expire
after **7 days**, causing weekly disconnections. Google's official
[expiration rules](https://developers.google.com/identity/protocols/oauth2#expiration)
explain the basic identity-scope exception. For ongoing calendar use, publish **In production**.
External unverified apps requesting sensitive or restricted scopes still show an
**unverified app warning screen** and have a **100-user cap**; see Google's
[app state overview](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview).
Any required sensitive-scope verification is your responsibility as the self-hoster for
your own project. Follow the [Google Calendar publishing guide](/docs/google-calendar#publishing-status-and-verification)
for verification requirements, exceptions and reconnecting expired grants.

## CalDAV foundation

CalDAV connections are not available in the app yet. The
[design and foundation](https://github.com/hourmere/hourmere/blob/main/docs/caldav.md)
provides encrypted credentials, guarded discovery (including calendar colour and advisory
write permission), internal owner-authorized persistence, and bounded busy-time
synchronization with sync-token recovery. Internal booking copies now support stable-resource
create, reschedule and cancel with conditional ETags and replay recovery. Production
workers and connection surfaces remain unavailable. Calendar copies do not send provider
invitations; Hourmere email delivery remains separate. External edits cause a conflict
instead of being overwritten. Unsupported recurrence/timezone responses fail closed; no real-account
compatibility is claimed. Relative discovery hrefs resolve against
the request URI, including nested endpoints that respond without redirects. Internal
decrypted credentials hide usernames and passwords from routine serialization and
spread/clone copies; explicit field reads remain sensitive. Raw caller inputs are not
protected by that wrapper. Real-provider compatibility testing is still pending.

中文：CalDAV 仍未开放应用入口或生产任务。内部服务已支持预约写入、同一资源改期及
取消，使用 ETag 防止覆盖外部修改，重放不会重复创建；不通过日历服务器发送邀请。
真实账号兼容性仍待验证。

Future CalDAV workers will need outbound DNS and verified HTTPS to the calendar server;
no new inbound port is needed. For private Nextcloud installations, the internal
interface accepts trusted operator host/port or private-network exceptions. These are
not application settings yet, and `WEBHOOK_PRIVATE_TARGETS` remains webhook-specific.
Private exceptions do not bypass TLS verification, allow cloud metadata/link-local
addresses, or authorize sending passwords to another origin. Use a certificate trusted
by the process; there is no “ignore certificate errors” option. Apply narrow egress
rules and, when configuration is introduced, keep web and worker policy consistent.

## Private identity providers

Organization single sign-on is available on self-hosted instances. Unset, empty or `true`
enables each protocol. Set `SSO_OIDC_ENABLED=false` or `SSO_SAML_ENABLED=false` to turn
that protocol off. Other values prevent startup. Existing `.env` files with unset or
empty settings use the on-by-default configuration after upgrade through both direct
startup and Compose. Use identical settings for web and worker. Set
`SSO_ENCRYPTION_KEY` before saving a provider, and configure working SMTP for mailbox
verification and recovery. See [single sign-on](/docs/sso).
`SSO_PRIVATE_TARGETS` lists identity
providers on a private network or on a port other than 443, and is empty by default; leave
it empty unless your identity provider needs it. It accepts only exact `host:port` entries
and permits private routing for exactly those entries. An entry can use public routing on a
non-default port if its DNS name is dotted and outside the excluded domains: `.local`,
`.internal`, `.localhost`, `home.arpa`, `service.arpa`, `.alt`, `.test`, `.example`,
`.invalid` and `.onion`. The rule covers each domain and its subdomains. HTTPS is required.
`SSO_PRIVATE_TARGETS` has its own allowlist separate from `WEBHOOK_PRIVATE_TARGETS`.
An invalid value stops startup. A valid entry applies only to outbound requests for an
enabled protocol.
See the [configuration reference](/docs/configuration#private-identity-providers).

## Proxy behavior and an existing proxy

The HTTPS override publishes TCP **80 and 443** and UDP **443** (HTTP/3), on Caddy's `proxy` service. Neither
`app` nor PostgreSQL publishes a host port. Caddy obtains and renews certificates, redirects
HTTP to HTTPS, and preserves the original Host while setting `X-Forwarded-For` and
`X-Forwarded-Proto`. The app's `PUBLIC_URL` is the external HTTPS origin used by origin
checks, redirects and Secure cookies. HTTPS origins also enable the app's HSTS header.

The bundled proxy defaults to `app:3000`. If it shares a Docker network with another
Hourmere stack, set `APP_UPSTREAM` in `.env` to the intended app's Docker hostname and
port. Choose a hostname unique across every network the proxy joins, then apply the
change with `./scripts/compose-up.sh -d --wait`.

Caddy has a fixed address (`PROXY_IP=172.30.62.2`) on a dedicated ingress network
(`PROXY_SUBNET=172.30.62.0/28`). Dynamic app and one-off app container addresses are allocated from
`PROXY_DYNAMIC_RANGE=172.30.62.8/29`, keeping Caddy's address outside that range. The worker
uses only the default network shared with PostgreSQL. The override sets `TRUSTED_PROXIES`
to Caddy's address so client-IP rate limits use the visitor address and ignore
client-supplied forwarding headers.
Do not replace this with a broad private-network range. If the subnet overlaps an existing
network or another deployment, change all three values (`PROXY_SUBNET`, `PROXY_IP` and
`PROXY_DYNAMIC_RANGE`) in `.env` before starting. Choose a free private subnet, a dynamic
range inside it and a free usable proxy address outside that dynamic range. Caddy's
certificates and state persist in `caddy-data` and `caddy-config` volumes. Caddy's global log
filter replaces the complete request URI with `REDACTED` and deletes request
headers and response headers (a redirect `Location` can repeat the URI), including on
upstream errors. This also protects encoded capability paths
and query strings. Retain this filter when customizing the root `Caddyfile`; the upgrade
helper reads that same file without rewriting operator customizations. Review upstream
filter changes alongside your edits before starting a new revision. Use
`./scripts/compose-up.sh` after edits so the running proxy loads them; a direct
`docker compose up` does not refresh the content digest. Configure the same URI,
request-header and response-header protections on any existing proxy.

For your own proxy or CDN, redact capabilities in both access and error logs, including
upstream failures: the segment after `/waitlist/` on personal and team booking suggestions
(`/{handle}/{slug}/waitlist/{entryId}.{token}/...` and
`/team/{teamSlug}/{slug}/waitlist/{entryId}.{token}/...`), and the token after `/book/`
on `/book/{token}`, `/embed/book/{token}` and `/api/v1/book/{token}/...`. Cover encoded
path segments as well as query strings, capability-bearing headers and response `Location` headers. Omitting the entire
request URI, as the bundled proxy does, avoids missing an encoded variant.

If you already operate a proxy, select `plain` during setup. This selects only
[`docker-compose.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.yml), which publishes `127.0.0.1:${PORT:-3000}:3000`; PostgreSQL remains
unpublished. Supply the exact public HTTPS origin and SMTP settings, then configure your
proxy to preserve the Host, set `X-Forwarded-Proto: https`, and replace untrusted incoming
`X-Forwarded-For` with the actual visitor address. Forward every path unchanged, including
`/api`, `/mcp`, `/sign-in/confirm`, `/app` and public booking pages.

Set `TRUSTED_PROXIES` to your controlled proxy's address **as the app sees it**, which can
be a Docker gateway rather than `127.0.0.1` for a host proxy. Keep the app's
`HTTP_KEEP_ALIVE_TIMEOUT` above the proxy's upstream idle timeout. A proxy in another
container cannot reach the host's loopback binding; give it a private shared network and
remove the app's host mapping in your own override. Do not expose port 3000 publicly.

For a private local trial, select `plain`, accept `http://localhost:3000`, leave SMTP empty,
and explicitly acknowledge the private trial prompt. Then use:

```sh
./scripts/compose-up.sh -d --build --wait
curl --fail http://127.0.0.1:3000/api/health
```

Without SMTP, sign-in links and ordinary booking emails appear in `docker compose logs app`.
Anyone who can read those links can act as their recipient. Setup requires SMTP for the
bundled public HTTPS path: sign-in requires email delivery. For a private HTTPS proxy test
without SMTP, run setup with synthetic SMTP settings, then clear `SMTP_URL` and `MAIL_FROM`
in the private `.env` before starting. Restrict the test to your machine or a private network,
use synthetic accounts and read sign-in mail privately from app/worker logs. The log mailer
is supported behind Caddy too, but must never be used for a public deployment. Never copy
those logs into reports. For a simple trial, prefer the loopback plain-mode sequence above.

## Custom booking domains

**Off by default.** Use a clean shell without exported overrides for the project’s private `.env`. Keep `CUSTOM_DOMAINS_ENABLED=false` and the single-host
`Caddyfile` in production until the operator explicitly approves rollout.
Self-hosted spaces retain attribution and need no paid plan. The switch is
instance-wide. Budget for [maintenance downtime](#retire-a-name-or-stop-abuse)
on the main site as well as customer domains before offering this feature.

### Prepare an isolated canary

Use a separate Compose project, synthetic data, private DNS, a test mail sink
and fresh volumes. Block external traffic. In a final test overlay, clear
published ports with `ports: !reset []` on `proxy` and, when selected,
`handshake`. Make all networks internal and run a client on the test network.
Use a fake ACME service for an issuance drill. The supplied `Caddyfile.custom-domains`
uses normal automatic HTTPS for the main site and explicitly selects Let's
Encrypt for on-demand certificates. **Before starting a rehearsal**, edit that
file in the isolated checkout to use a test issuer for **both** sites. Also
change the ordinary `Caddyfile` to use the test issuer for rollback. For a
local TLS check with Caddy's test CA, add `tls internal` inside the main site and replace the
customer site's `issuer acme …` line with `issuer internal`, keeping `on_demand`.
Trust the test CA only in the rehearsal clients and web process. Copy only
the public root certificate from `/data/caddy/pki/authorities/local/root.crt`
after Caddy starts. In a rehearsal-only Compose overlay, mount that file
read-only into `app`, set its `NODE_EXTRA_CA_CERTS` to the mounted path and
recreate the app before connecting a name. Keep chain and hostname checks enabled.

### Enable in order

1. Start with the switch off. Back up the database and edge state, migrate
   the selected release and verify main health, booking and worker health.
   Use the same release, `BETTER_AUTH_SECRET`, main origin and domain policy
   on every role. Run either `all` or both `web` and `worker`.
2. Keep `PUBLIC_URL` on the HTTPS main hostname without a port or path.
   Publish a stable, distinct name you control. Set `CUSTOM_DOMAINS_TARGET`
   to that bare name, without a trailing dot. Point its A records directly
   at the public IPv4 ingress addresses. Remove stale AAAA and CNAME records. Confirm CAA
   permits the issuer and TCP 80/443 reach the edge. Reserve admin and other
   operator zones in `CUSTOM_DOMAINS_RESERVED_ZONES`. Main, target and configured
   mail domains are already reserved. Set exactly two independent validating
   resolver IPs in `CUSTOM_DOMAINS_RESOLVERS` and all the target's public IPv4
   addresses in `CUSTOM_DOMAINS_INGRESS_IPS`. Use comma-separated lists.
   Both resolvers must see exactly this set. Simulate these answers inside
   the isolated network for a drill. Use syntactically public names under
   separate registrable domains for the target and the customer. Reserved
   examples such as `.test` and `example.org` will fail validation.
3. In the project's private `.env`, append `:docker-compose.custom-domains.yml`
   **inside** the closing quote of `COMPOSE_FILE`. Keep the base, any image
   selection, the proxy and any worker. Keep test isolation overrides last.
   This example uses a source install with a separate worker.

   ```dotenv
   COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml:docker-compose.worker.yml:docker-compose.custom-domains.yml'
   ```

4. Reserve two different free IPs in `PROXY_SUBNET`, outside `PROXY_DYNAMIC_RANGE`.
   Caddy uses `PROXY_IP` (default `172.30.62.2`), the only trusted peer and the
   probe destination on 443. The app binds its private approval listener to
   `CUSTOM_DOMAINS_ASK_ADDRESS` (default `172.30.62.3`) on port 9081. Change
   both addresses when moving the subnet. Only `proxy` and `app` belong on
   ingress. Keep 9081 and Caddy's admin API unpublished. The public upstream
   is fixed at `app:3000` and ignores `APP_UPSTREAM`. A cross-host proxy requires mTLS.
   Reserve a separate `HANDSHAKE_SUBNET` (default `172.30.63.0/29`) for the
   HAProxy TCP listener (`HANDSHAKE_IP`, default `172.30.63.2`) and Caddy
   (`HANDSHAKE_CADDY_IP`, default `172.30.63.3`). Change all three together on
   overlap. Only this exact listener may send PROXY headers. Verify real
   source IP preservation through any upstream firewall or load balancer.
   Stop the corresponding service before a one-off Compose run that needs its
   fixed address.
5. Drain the old services. Keep the database running. With the proxy and
   handshake listener stopped, validate both configurations in the pinned
   images. Check that the selection includes `proxy`, `handshake`, `app`, `db`
   and any separate `worker`.

   ```sh
   unset COMPOSE_FILE CUSTOM_DOMAINS_ENABLED &&
   docker compose config --services &&
   docker compose run --rm --no-deps proxy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile &&
   docker compose run --rm --no-deps handshake haproxy -c -f /usr/local/etc/haproxy/haproxy.cfg
   ```

6. Only after validation, set `CUSTOM_DOMAINS_ENABLED=true` on all roles
   and recreate them together. Start from source as below, omitting
   `--build` for an image install.

   ```sh
   unset COMPOSE_FILE CUSTOM_DOMAINS_ENABLED && ./scripts/compose-up.sh -d --build --wait
   ```

7. Check `/api/health` and `customDomainsEnabled` in `/api/v1/instance` on main.
   Confirm the worker runs `booking-domain-verifier-v1`. Follow the
   [domain setup guide](/docs/custom-domain-setup) for a controlled subdomain.
   Check the separate TXT owner and direct CNAME privately on both resolvers.
   The overlay selects `Caddyfile.custom-domains`. Its HTTPS catch-all
   enables `tls { on_demand }` and asks `http://app:9081/internal/tls/ask`
   before on-demand issuance. Preserve strict SNI matching and log redaction.
   A positive DNS check alone cannot activate the site. The web process must
   also complete a trusted handshake to the pinned proxy with the exact SNI.
   Verify the exact TLS name, chain and expiry, then open its booking path over
   HTTPS. Only eligible booking paths on an approved customer host can upgrade
   from HTTP with GET or HEAD. The redirect drops the query. Check that
   mismatched SNI and Host fail and that neither public site
   exposes `/internal/tls/ask`. Book via main and the alias with third-party
   cookies blocked. Check both widget modes, a different owner's event (404),
   spoofed forwarded headers, DNS loss and a cold restart. Rehearse retirement,
   restore and rollback below before admitting users.

When enabled, a missing or matching target, insecure main origin, partial DNS
pair or invalid addresses prevent startup. With verification configured,
`web` and `all` also require private TLS settings and a trusted proxy.
Leaving **both** DNS lists empty stops verification and TLS approval. It does
not disable management or immediately cut off existing pages. Use the switch
to stop service. Startup checks local settings only. Verify role agreement,
resolver independence and edge isolation separately.

### Capacity and alerts

Only HAProxy publishes TCP 80 and 443 in this overlay. QUIC is disabled.
Keep Caddy private. Before TLS approval, the gate limits customer connections
to 20 concurrent and 60 per 10 seconds per socket source IP, 512 concurrent
in total. Above 200 per second across sources it refuses customer connections
for 10 seconds after the last overload. Main SNI keeps a separate budget.
After five consecutive unavailable lookups, the web process pauses approvals
and new issuance for 30 seconds, then allows one trial lookup. These limits
assume one edge. Multiple replicas need a shared upstream limit. Each private
listener admits eight concurrent lookups with a 500 ms deadline. Count 204
approvals, 403 denials, 429 throttles and 503 outages separately. Only
unavailability trips the application breaker.

Allow five challenges per organization per 24 hours, including rotations.
Status refreshes do not request DNS checks. Initial issuance windows share
database limits of 100 per account per three hours, 20 per registrable domain
per seven days and two per hostname per hour. Failures cost an attempt.
Active loads and renewals have separate capacity. Monitor actual issuer orders,
authorization failures and retry hints separately. Pause onboarding near
limits, honor `Retry-After` and retain the same ACME account and storage.

Configure external monitoring to collect aggregate counts and timings only.
Keep names, proofs, URLs, headers and redirect targets out of logs and metrics.

| Signal | Operator response |
| --- | --- |
| Growing verifier backlog or proof age | Check the worker schedule (up to 20 due claims per minute), resolver agreement, TXT propagation, flattening and stale AAAA. Successful checks recur about every six hours. Alert before a 24-hour lease lapses. Uncertain DNS cannot extend it. |
| Sustained throttling, slow approvals, 503s, repeated breaker trips or `ERROR booking-domain-tls: queue unavailable` | Check source IP preservation, database health, private connectivity and issuer capacity. Roll back on widespread failure. |
| `WARN booking-domain-tls` within 14 days of expiry or `ERROR booking-domain-tls` within seven days | Route warnings to operators and page on errors. Active probes are due after 23 hours. Expiry checks run at startup and every 12 hours. Check renewal, CAA, ports and persistent storage before retrying. |
| Retiring names past the redirect window or stale cleanup receipts | Schedule offline maintenance and check for late orders. Investigate missed releases after quarantine. |

### Retire a name or stop abuse

Share main links before disconnecting. A cached certificate and fresh positive
DNS recheck can allow a matching HTTPS booking page to redirect to main for
at most 24 hours. Verify that new links use main and cold handshakes fail.
For suspected transfer or abuse, block that exact name at ingress immediately.
Drain old processes, set `CUSTOM_DOMAINS_HELD_NAMES` to the comma-separated
list of exact held names on every role including maintenance, then restart.
Keep the list outside the backup, notify the verified owner via main and
retain only restricted audit evidence. Lift a hold only after review and
require fresh proof.

**Certificate cleanup requires downtime for the whole bundled deployment,
including main.** Drain traffic. Stop `handshake`, every proxy, app, worker
and other storage writer. Leave the database running. Follow the
[offline cleanup procedure](https://github.com/hourmere/hourmere/blob/main/docs/custom-domain-cleanup.md)
to check the precise store, preview with `dry-run` and confirm `offline`.
Run after the redirect window and again after seven days of quarantine.
For abuse, deletion or lost DNS, evict promptly. The tool supports the
bundled Caddy 2.11 file store and single-name production Let's Encrypt leaves.
It refuses other issuers, including test certificates. Never bypass a refusal.
After restart verify cold denial, main health and a neighboring active page.

### Restore domain state before startup

The helper hashes `Caddyfile.custom-domains` and `haproxy.custom-domains.cfg` while this overlay is selected.
Use those filenames for digest comparisons and save all three configuration files in
the backup procedure below. Preserve and encrypt backups of `caddy-data` and
`caddy-config`, including the ACME account and keys.

1. Follow [Back up and restore](#back-up-and-restore) with the switch off,
   the single-host proxy selected and all application listeners and job runners offline.
   Keep the current hold list and original main origin and secrets. Restore
   the database and queues together. Use a reviewed release with migrations
   through at least 0221 and the current replay code.
2. [Reconcile and replay deletion exclusions](#replay-deletion-exclusions)
   **before startup**. With entries, replay the complete current inventory
   twice and require both verified counts to match. Replay invalidates all
   restored domain approvals, including those outside the inventory.
   Stop on any error, unexplained empty inventory or missing receipt.
3. **Only if independently certain there are no exclusions to replay**,
   build or select the recovery image as in the replay instructions and run
   the same domain invalidation directly. The replay CLI rejects an empty list.

   ```sh
   unset COMPOSE_FILE COMPOSE_PROJECT_NAME APP_IMAGE CUSTOM_DOMAINS_ENABLED &&
   docker compose run --rm --no-deps app npm run db:migrate &&
   docker compose run --rm --no-deps app node --input-type=module -e '
     import { createDb, createPool } from "@hourmere/db"
     import { invalidateRestoredBookingDomains } from "@hourmere/db/booking-domains"
     const db = createDb(createPool(process.env.DATABASE_URL))
     try {
       await db.transaction().execute(invalidateRestoredBookingDomains)
     } catch {
       process.exitCode = 1
     } finally {
       await db.destroy()
     }'
   ```

4. Require exit 0. Confirm no pending, verified or active names and no
   issuance leases remain. Proofs, TLS observations and cleanup receipts
   are invalidated. Quarantine deadlines and quotas survive. Reconcile
   post-backup holds, ownership, policy, orders and certificate storage.
   Start main only after replay and reconciliation. Before re-enabling
   domains, repeat offline cleanup and require each owner to verify afresh
   before serving their page.

### Roll back to main only

1. Block customer traffic. Keep `CUSTOM_DOMAINS_TARGET` set while the
   catch-all is present. Set `CUSTOM_DOMAINS_ENABLED=false` on every role
   and run `unset COMPOSE_FILE CUSTOM_DOMAINS_ENABLED && ./scripts/compose-up.sh -d --wait`.
   Verify main bookings, main share links, disabled discovery, refused
   approvals and no custom page or redirect even with cached TLS.
2. Run `docker compose stop handshake` to release the ports. Remove only
   `:docker-compose.custom-domains.yml` from the private `COMPOSE_FILE`
   selection. Drop any drill-only references to `handshake`, keeping the
   test proxy isolated. Retain the project identity, HTTPS proxy, worker and volumes.
   Run `./scripts/compose-up.sh -d --wait` again to restore the original
   `Caddyfile`. Expect a brief interruption. Verify main health and sign-in,
   a main booking and denial of old aliases after a cold start.
3. Keep control of the DNS target and deny stale CNAMEs. Preserve the ACME
   account and keys. The kill switch preserves claims. Reconcile outstanding
   retirements and cleanup before a new opt-in.

### 自定义预约域名运维

自定义域名默认关闭。请先清除可能覆盖项目私有 `.env` 的环境变量。运维方明确批准上线前，生产环境保持 `CUSTOM_DOMAINS_ENABLED=false`，
继续使用原来的 `Caddyfile`。开关影响整个实例。自托管无需套餐，保留署名。
**清理证书时主站也要停机**，请提前安排维护窗口。

演练请使用单独的 Compose 项目、全新卷、模拟数据、私有 DNS 和测试收件箱。
最后追加演练覆盖文件，在 `proxy` 和选用的 `handshake` 下设 `ports: !reset []`，所有网络设为内部网络，
客户端放在测试网络内，阻断外部连接。默认配置会向 Let's Encrypt 申请客户域名证书。
**启动前**在隔离副本的 `Caddyfile.custom-domains` 中为主站和客户域名都改用模拟 ACME
服务，回退用的 `Caddyfile` 也须改用测试签发方。
如使用 Caddy 内置 CA，在主站块加入 `tls internal`，将客户域名块的 `issuer acme …`
替换为 `issuer internal`，保留 `on_demand`。仅在演练客户端和 Web 进程中信任测试 CA，
保留证书链及主机名校验。启动后仅复制上述根证书公钥文件，在演练专用覆盖文件中
以只读方式挂载到 `app` 并将 `NODE_EXTRA_CA_CERTS` 设为容器内路径，重建应用后再连接域名。

1. 关闭开关，备份数据库及入口状态，完成迁移，检查主站健康、预约及后台任务。
   运行 `all`，或同时运行 `web` 和 `worker`。各角色须使用相同版本、`BETTER_AUTH_SECRET`、
   主站地址和域名策略。主站保留不带端口和路径的 HTTPS `PUBLIC_URL`，
   另设自有入口主机名 `CUSTOM_DOMAINS_TARGET`，只用 A 记录直指公网 IPv4 地址，
   删除过期的 AAAA 和别名。检查 CAA 是否允许签发及 TCP 80/443 是否可达。
   主站、入口及已配置的邮件域名自动保留。将其他运维域名加入 `CUSTOM_DOMAINS_RESERVED_ZONES`。
   在 Web 和后台进程中统一配置两个独立的验证型递归 DNS 服务器
   `CUSTOM_DOMAINS_RESOLVERS` 及入口全部公网 IPv4 地址 `CUSTOM_DOMAINS_INGRESS_IPS`，用逗号分隔。
   两台解析器的结果都必须与地址清单完全一致。演练只在隔离网络内模拟这些应答。
   入口和客户主机名须符合公网格式且分属不同的可注册域名，不能使用 `.test` 或 `example.org`。
2. 在私有 `.env` 的 `COMPOSE_FILE` 结束引号前追加 `:docker-compose.custom-domains.yml`，
   保留内置 HTTPS 代理、镜像和独立后台进程等已有选项，演练隔离配置始终放在最后。
   入口网络只允许代理和应用加入。
   `PROXY_IP`（默认 `172.30.62.2`）是唯一可信代理，也是 443 探测目标。
   `CUSTOM_DOMAINS_ASK_ADDRESS`（默认 `172.30.62.3`）是应用的审批监听地址。
   更换网段时一并修改两者，选取动态分配范围外的不同空闲地址。
   公共请求只转发到 `app:3000`，忽略 `APP_UPSTREAM`。禁止公开 9081 和 Caddy 管理接口，跨主机需另配双向 TLS。
   HAProxy 和 Caddy 另用 `HANDSHAKE_SUBNET`（默认 `172.30.63.0/29`），
   两个地址分别为 `HANDSHAKE_IP`（默认 `172.30.63.2`）和
   `HANDSHAKE_CADDY_IP`（默认 `172.30.63.3`），网段冲突时一起修改。核实入口能看到真实客户端 IP。
3. 排空流量，保持数据库运行。单次运行容器前先停止占用同一固定地址的服务。
   停止代理和 `handshake`，用上方命令核对服务列表、校验 Caddy 和 HAProxy 配置。
   校验通过后才在所有角色设置 `CUSTOM_DOMAINS_ENABLED=true` 并一起重建，镜像安装省略 `--build`。
   主站未使用 HTTPS、入口缺失或与主站相同、DNS 设置缺一项或地址无效都会阻止启动。
   启用验证时，Web 进程还须配置私有 TLS 审批端口和可信代理。两项 DNS 设置都留空时，
   只有验证和审批停止，仍可管理域名，已有页面也可能继续服务。需要停用时请关闭总开关。
4. 检查主站 `/api/health`、`/api/v1/instance` 的 `customDomainsEnabled` 及
   `booking-domain-verifier-v1` 的运行情况。按[连接指南](/docs/custom-domain-setup)
   添加受控子域名，私下核对两台解析器的 TXT 和直连 CNAME 应答。覆盖文件选用
   `Caddyfile.custom-domains`，其中 `tls { on_demand }` 启用按需签发，签发前先调用私有审批接口。
   保留严格的 SNI 校验和日志脱敏。Web 进程对固定代理发起握手，核对证书链、准确域名和有效期后才能激活。
   禁用第三方 Cookie 后分别通过主站和自定义域名预约，测试两种嵌入方式、其他空间的活动
   （应返回 404）、伪造转发头、DNS 丢失和冷启动。只有获准的预约路径可通过 GET 或 HEAD
   从 HTTP 跳转至 HTTPS，跳转时丢弃查询参数。SNI 与 Host 不匹配时请求应失败，
   两个站点均无法访问 `/internal/tls/ask`。开放使用前演练退役、恢复和回退。

**配额和熔断。** 仅 HAProxy 对外开放 TCP 80/443，禁用 QUIC。客户域名每 IP 并发上限 20，
每 10 秒最多 60 次，全局并发上限 512。每秒超过 200 次后，至最后一次超限后 10 秒内
拒绝连接，主站单独计量。多副本须另设共享限额。每个私有审批监听器允许 8 个并发查询，
限时 500 毫秒。分别统计通过（204）、拒绝（403）、限流（429）和不可用（503）。
连续 5 次不可用后，Web 进程暂停审批和新签发 30 秒，再试探一次。

每个空间每 24 小时最多申请 5 次证明，含轮换。刷新状态不会触发 DNS 检查。
首次签发尝试每账户每 3 小时最多 100 次，每个可注册域名每 7 天最多 20 次，
每个主机名每小时最多 2 次，失败仍计数。加载现有证书和续期另计。
单独监控签发方的实际订单和授权失败，接近限额时暂停接入并遵守 `Retry-After`。
保留原 ACME 账户和存储。

**告警。** 外部监控仅采集汇总计数和耗时。日志和指标中不得记录客户域名、证明、
网址、请求头或跳转目标。

- 验证任务每分钟最多检查 20 条，成功后约每 6 小时复查。积压持续增长或 24 小时租约
  即将到期时告警，检查任务调度、TXT 传播、CNAME 扁平化和残留 AAAA。结果不确定时不会续租。
- 持续限流、审批延迟、503、反复熔断或出现 `ERROR booking-domain-tls: queue unavailable`
  时检查来源 IP、数据库、私网连通性及签发额度。大面积失败时回退。
- 活跃证书距上次探测 23 小时后需复查。启动时及每 12 小时检查到期时间。
  将 `WARN booking-domain-tls`（14 天内到期）转给运维，`ERROR booking-domain-tls`
  （7 天内到期或已过期）立即通知值班人员。检查续期、CAA、端口和持久化存储。

**退役和滥用处置。** 先分享主站链接再断开。证书仍在缓存且两台解析器复核通过时，
原预约页才可能经 HTTPS 跳至主站，最长 24 小时。检查新链接指向主站且冷握手失败。
疑似转让或滥用时立即在入口封锁对应主机名，排空旧进程。在各角色及维护环境的
`CUSTOM_DOMAINS_HELD_NAMES` 中加入完整主机名，以逗号分隔，统一重启。
在备份之外保存最新封锁名单，通过主站通知已验证的所有者，限制审计证据的访问。
人工复核后才能解除封锁，再要求所有者重新证明控制权。

跳转窗口结束后及隔离满七天后各执行一次[离线清理](https://github.com/hourmere/hourmere/blob/main/docs/custom-domain-cleanup.md)，
检查积压和迟到的证书。遇到滥用、删除或 DNS 失效应尽快清理。排空流量，停止 `handshake`、
所有代理、应用、后台任务及其他写入进程，仅保留数据库。确认正确的数据卷后先执行 `dry-run`，
再执行 `offline`。工具仅支持随附的 Caddy 2.11 文件存储及单域名生产版 Let's Encrypt 证书。
遇到其他签发方（含测试证书）或拒绝清理时请停止并排查。重启后确认旧域名冷握手失败，
主站及其他活跃域名正常。

**启动前恢复。** 备份两个 Caddy 配置和 `haproxy.custom-domains.cfg`，加密备份
`caddy-data` 和 `caddy-config`。按[备份和恢复](#back-up-and-restore)操作，
保持总开关关闭，选用单主站代理，所有入口、应用和任务进程离线。保留原密钥、主站地址和
最新封锁名单，数据库与任务队列一起恢复。使用包含至少 0221 迁移和当前重放代码的版本。
先[核对并重放删除排除清单](#replay-deletion-exclusions)，有记录时重放两次，两次核验数均须
与最新清单一致。重放会作废全部域名的旧审批。记录缺失、意外为空或执行失败时保持离线。
**仅当独立核实确无排除记录时**，才按上方英文恢复步骤第 3 步，在迁移后直接调用
`invalidateRestoredBookingDomains`。要求退出码为 0，确认没有待验证、已验证、活跃域名
或签发租约。旧证明、TLS 观测和清理回执失效，隔离期限与配额保留。核对备份后的封锁、
所有权、策略、订单及证书存储，再只启动主站。再次启用前重新离线清理，域名须重新验证才能使用。

**回退到主站。** 封锁客户域名流量，保留 `CUSTOM_DOMAINS_TARGET`，在所有角色设置
`CUSTOM_DOMAINS_ENABLED=false`，执行 `unset COMPOSE_FILE CUSTOM_DOMAINS_ENABLED && ./scripts/compose-up.sh -d --wait`。
确认主站可预约，新链接使用主站，实例开关关闭，审批被拒绝，缓存证书也不能提供页面或跳转。
运行 `docker compose stop handshake` 释放端口，仅从 `COMPOSE_FILE` 移除自定义域名覆盖文件，
演练配置也要去掉对 `handshake` 的引用，继续隔离测试代理。
保留项目、代理、后台进程和数据卷。再运行 `./scripts/compose-up.sh -d --wait`，代理会短暂重启。
核实主站健康、登录及预约，冷启动后旧域名不可用。继续控制入口目标并拒绝遗留 CNAME。
关闭开关会保留申请，重新启用前应核对退役和清理任务。

## Migrate an existing installation to Caddy

Take a full backup using your current configuration first. Update to the reviewed source
revision and keep the existing secrets, database volume and **existing Compose project
name**. Determine that name with `docker compose ls` or the containers' Compose labels;
old default installations use `hourmere`. Changing it would select a different database.
Stop the old app and any worker during the switch; stop an existing proxy before Caddy
claims 80/443. Configure a real SMTP provider and explicit HTTPS `PUBLIC_URL` in `.env`,
point only DNS A at the host, and allow the ports listed above.

Older `.env` files may lack every deployment setting below. This sequence replaces or adds
the keys, rather than silently relying on `sed` matching an existing key. Set the project
name to the original one and select a free subnet before running it. It preserves the
separate-worker overlay when selected in `.env`:

```sh
umask 077
env_update=$(mktemp .env.update.XXXXXXXX)
awk '
  /^COMPOSE_FILE=/ {
    selection = $0
    sub(/[[:space:]]+#.*$/, "", selection)
    if (selection ~ /[=:"\047]docker-compose\.worker\.yml([:"\047[:space:]]|$)/)
      worker = ":docker-compose.worker.yml"
  }
  !/^(COMPOSE_PROJECT_NAME|COMPOSE_FILE|APP_IMAGE|PROXY_SUBNET|PROXY_IP|PROXY_DYNAMIC_RANGE|DATABASE_URL)=/ { print }
  END { print "COMPOSE_FILE=docker-compose.yml:docker-compose.proxy.yml" worker }
' .env > "$env_update"
cat >> "$env_update" <<'EOF'
COMPOSE_PROJECT_NAME=hourmere
APP_IMAGE=hourmere:local
PROXY_SUBNET=172.30.62.0/28
PROXY_IP=172.30.62.2
PROXY_DYNAMIC_RANGE=172.30.62.8/29
EOF
chmod 600 "$env_update"
mv "$env_update" .env
```

Review the private file locally, then run `docker compose build`, `docker compose pull proxy db`
and `./scripts/compose-up.sh -d --wait`. Verify HTTPS health, sign-in and a booking before
reopening traffic. Do not recreate or delete the database volume. If the old installation
used a custom Compose override, carry its settings over deliberately; `.env` entries alone
do not forward arbitrary server variables. If resizing an already deployed `/29` ingress
network, stop app/worker/proxy, remove only that project's obsolete ingress network, then
start again; Docker cannot resize an existing network. Keep database volumes intact.

## Zoho CPaaS email feedback

Set a random `MAIL_WEBHOOK_SECRET` in the deployment environment. For example, use
`openssl rand -hex 32` to generate the value and store it in the private `.env`. Recreate
the app and any separate worker so both enforce the same suppression list. Keep the
existing `SMTP_URL` and `MAIL_FROM` for sending.

1. In Zoho CPaaS, open the sending Agent's **Webhooks** tab and choose **Add webhook**.
   Enter `https://<your-hourmere-host>/api/mail/zeptomail/events` using your `PUBLIC_URL`
   host. Select **Soft bounces**, **Hard bounces** and **Feedback loop**, and leave the
   optional Authorization header blank. Click **Verify** and save the webhook. Hourmere
   returns HTTP 200 to the unsigned probe and ignores its contents.
2. After saving the webhook, click **Authentication Key** at the top right of the
   **Webhooks** tab. Enter the exact value of `MAIL_WEBHOOK_SECRET` and save it.
3. Use **Send Test** to check the setup.

Hourmere acknowledges unsigned callbacks with HTTP 200 without recording them. Set the
**Authentication Key** for feedback to take effect. Hourmere records feedback only from
callbacks with a valid `producer-signature`. Duplicate callbacks receive HTTP 200, and
valid signed batches report any skipped malformed details in `skipped`.

Hard bounces and complaints suppress the affected address immediately. Three distinct soft
bounces for one address within seven days also suppress it. Suppressed jobs end without
sending. User-requested sign-in links and SSO mailbox proofs still send within their usual
limits. Completing either clears the address's suppression. Hourmere keeps hashed feedback
events for 37 days. Active suppression entries retain the address for operators.
When a security notice is suppressed, the worker logs `notice_email_suppressed` with the
reason and omits the recipient address.
An operator can check the suppression list and remove an entry after resolving the delivery
problem. See [manage suppressed email addresses](/docs/troubleshooting#manage-suppressed-email-addresses).

### 配置邮件退信和投诉回调

在部署环境中设置随机的 `MAIL_WEBHOOK_SECRET`，然后重新创建应用容器和独立工作进程。

1. 在 Zoho CPaaS 中打开发送邮件的 Agent 的 **Webhooks** 标签页，选择 **Add webhook**。
   按 `PUBLIC_URL` 的域名填写 `https://<你的 Hourmere 域名>/api/mail/zeptomail/events`。
   勾选 **Soft bounces**、**Hard bounces** 和 **Feedback loop**，将可选的 Authorization 请求头留空。
   点击 **Verify** 并保存 webhook。Hourmere 会向未签名的验证请求返回 HTTP 200，并忽略请求内容。
2. 保存 webhook 后，点击 **Webhooks** 标签页右上角的 **Authentication Key**，
   填入与 `MAIL_WEBHOOK_SECRET` 完全相同的值并保存。
3. 使用 **Send Test** 检查配置。

Hourmere 对未签名的回调返回 HTTP 200，且不会写入记录。配置 **Authentication Key** 后，
带有有效 Zoho `producer-signature` 的回调才能记录反馈。
重复回调也会收到 HTTP 200。已验证的批次会继续处理有效明细，并用 `skipped` 返回跳过的无效明细数量。

硬退信和投诉会立即暂停向对应地址发送邮件。同一地址在七天内有三封不同邮件软退信时也会暂停发送。
被抑制的邮件任务会结束。用户主动请求的登录链接和 SSO 邮箱验证邮件仍按原有限额发送。
用链接登录或完成邮箱验证后，对应地址会解除抑制。反馈事件中的收件地址使用哈希存储，
并在 37 天后清理。当前抑制记录保留地址供实例管理员查看。
安全通知被抑制时，工作进程会记录 `notice_email_suppressed` 和抑制原因，省略收件地址。
实例管理员可以在排除投递问题后[解除抑制](/docs/troubleshooting#manage-suppressed-email-addresses)。

## Follow-up host notes

Self-hosting enables host-written follow-up notes by default. They are sent from your
instance's mail domain to invitee and guest addresses that Hourmere has not verified.
To disable note writes and omit even previously saved notes from outgoing follow-ups,
set `FOLLOW_UP_HOST_NOTES_ENABLED=false` in the deployment's private `.env` or process
environment. Built-in follow-up mail still sends, and stored notes are retained.

Cloud startup requires `FOLLOW_UP_HOST_NOTES_ENABLED=false` even when the separate
workflow email pilot is enabled. On self-hosted installations the notes setting also
controls custom workflow email text. Set the same value on every web and worker process, including
the combined `all` role, and recreate all affected processes together. The bundled Compose
worker inherits it from the app; supply it to both roles in a custom deployment. See the
[configuration reference](/docs/configuration#email-and-registration) and
[host-note abuse policy](/docs/notifications#host-notes-and-hosted-email-abuse-controls).

## Run workers separately

The default `HOURMERE_ROLE=all` runs the API, booking email jobs and calendar synchronization
in one container. After setup, run these commands from the deployment checkout.
In every guarded block below, plain mode requires removing both lines of the proxy
verification (the `grep -qx proxy` line and its following failure-message line) before
pasting:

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

The helper rewrites only
`COMPOSE_FILE` in your private `.env`, keeps its mode `600`, and preserves the existing
proxy selection. It accepts quoted, unquoted and `export COMPOSE_FILE=` assignments, adds
the setting if missing, and can be run again safely. It refuses a symlink `.env`.
A shell-exported `COMPOSE_FILE` overrides `.env`. Each guarded block unsets it only inside
its own subshell; standalone Compose commands need their own `unset COMPOSE_FILE` so they
read `.env` too.

Unsupported or ambiguous `COMPOSE_FILE` syntax, including YAML-style `COMPOSE_FILE: ...`,
is refused without changes. A leading UTF-8 BOM is also refused: save `.env` as UTF-8
without BOM, then rerun. The helper preserves LF or CRLF line endings when appending a
missing setting. If old instructions left a suffix outside the quotes, such as
`COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml':docker-compose.worker.yml`,
move `:docker-compose.worker.yml` inside the closing quote, retaining every existing file.
Use the complete HTTPS or plain-mode line below and keep any custom overlays inside the quotes.

For a manual edit, replace the **whole line**, including its quotes. Bundled HTTPS uses:

```dotenv
COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml:docker-compose.worker.yml'
```

Plain mode uses:

```dotenv
COMPOSE_FILE='docker-compose.yml:docker-compose.worker.yml'
```

Run the verification command above after any manual edit. The tracked overlay
automatically sets the app to `HOURMERE_ROLE=web` and the worker to
`HOURMERE_ROLE=worker`, so exactly one service runs
jobs; no separate role edit or change to [`docker-compose.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.yml) is needed. The worker uses
the same image, environment and secrets as the base app, and its port stays unpublished.
A web-only deployment needs a running worker for queued sign-in email, booking email and
calendar updates. The worker exposes only `/api/health` for health checks. Keep web and
worker on the same version and secrets. Development's [`docker-compose.dev.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.dev.yml) and
`hourmere-dev` project remain independent of this production selection.

If moving from the old commented worker block, follow
[Upgrading from a pre-1.0 checkout](#upgrading-from-a-pre-10-checkout) before changing the source revision.

### Switch back to a single container

Remove the worker container while the overlay is still selected:

```sh
unset COMPOSE_FILE && docker compose rm -sf worker
```

Remove any old `HOURMERE_ROLE=web` setting from `.env`. Then deselect the overlay with the helper:

```sh
(
  unset COMPOSE_FILE &&
  ./scripts/disable-worker.sh &&
  compose_services=$(docker compose config --services) &&
  { ! printf '%s\n' "$compose_services" | grep -qx worker ||
    { echo "Worker service is still enabled; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  { printf '%s\n' "$compose_services" | grep -qx proxy ||
    { echo "Proxy service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  ./scripts/compose-up.sh -d --build --wait
)
```

Its default `all` role resumes job processing.
Removing the container before deselecting the overlay prevents an orphaned worker from
continuing to process jobs.

Compose allows 35 seconds to stop a process, leaving margin around the server's 10-second
HTTP drain and 20-second job drain. Preserve that grace period in deployment overrides.

## Private webhook receivers

The default webhook policy accepts only public HTTPS receivers. Self-hosted operators may
set `WEBHOOK_PRIVATE_TARGETS` to exact trusted private destinations; see the
[configuration reference](/docs/configuration#private-webhook-receivers) for syntax and
restrictions. **Hourmere Cloud MUST NEVER set this setting.** It is empty by default, and
nonempty configurations print a startup warning without listing destinations.

For an n8n receiver on the same Compose network, keep the tracked files unchanged and
create your own `docker-compose.webhooks.yml` override. This example adds a dedicated
receiver network to both the web process and job runner, while retaining their database
network and the proxy's existing ingress network:

```yaml
services:
  app:
    networks:
      default:
      webhook-receivers:
  worker:
    networks:
      default:
      webhook-receivers:
  n8n:
    image: ${N8N_IMAGE:?set a pinned n8n image in .env}
    networks:
      webhook-receivers:
    volumes:
      - n8n-data:/home/node/.n8n
    restart: unless-stopped

networks:
  webhook-receivers:

volumes:
  n8n-data:
```

Set these entries in your private `.env`, retaining the proxy overlay only when you use
the bundled HTTPS proxy. Keep the custom override after the worker overlay:

```dotenv
COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml:docker-compose.worker.yml:docker-compose.webhooks.yml'
WEBHOOKS_ENABLED=true
WEBHOOK_PRIVATE_TARGETS=n8n:5678
```

Also set the independent `WEBHOOK_ENCRYPTION_KEY` as described in the configuration
reference, and set `N8N_IMAGE` to the pinned n8n image you operate. Configure n8n's own
authentication, backups and private editor access separately; this example publishes no
n8n port. Verify the worker selection and recreate both app and worker:

```sh
(
  unset COMPOSE_FILE &&
  compose_services=$(docker compose config --services) &&
  { printf '%s\n' "$compose_services" | grep -qx worker ||
    { echo "Worker service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  { printf '%s\n' "$compose_services" | grep -qx proxy ||
    { echo "Proxy service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  ./scripts/compose-up.sh -d --build --wait
)
```

Create a webhook endpoint using
`http://n8n:5678/webhook/<your-workflow-path>` through the REST API.
The service name resolves inside that network, and the worker sends the event with the
usual HMAC headers. Require signature verification in the receiving workflow. HTTP is
unencrypted within the selected network; use HTTPS where transport confidentiality is
required. The allowlist trusts a host and port, not a single URL path.

For an existing LAN receiver, list its exact private IP and port, for example
`192.168.1.10:8080`, and use `http://192.168.1.10:8080/hook`. A narrow CIDR and port can
cover a controlled receiver network. `localhost` or `127.0.0.1` refers to the delivering
container itself, rather than the Docker host or another service. Keep operator-selected
destinations narrow: organization owners/admins can configure any path at an allowed
destination. IP/CIDR entries also allow every virtual host resolving entirely into the
range: administrators choose the URL hostname and HTTP Host header, so a reverse proxy
routing by Host may expose multiple internal services. Delivery records include HTTP
status (`httpStatus`, stored as `http_status`) and reveal whether an allowed internal
destination responded; this visibility is inherent to allowing it.
Configure the same setting on every web and worker process and recreate them
together when changing it. Saving an endpoint performs no DNS lookup or network probe;
delivery re-resolves and revalidates every DNS answer on every attempt.

## Back up and restore

Back up the full database (`auth`, `public` and `pgboss` schemas), `.env`, the checked-out
commit, the host `Caddyfile` (including operator customizations), and Caddy's data/configuration.
Protect backups as sensitive data. Preserve all
signing/encryption keys: for example, losing `CALENDAR_ENCRYPTION_KEY` makes saved calendar
tokens unreadable. The saved `.env` includes `COMPOSE_FILE`, so the backup also records
whether the tracked worker overlay is enabled. Do not generate replacement secrets during
a restore.

For the default HTTPS deployment, stop the app before taking a logical custom-format dump.
Stop any separate worker too. The database stays running; these commands do not remove
volumes. Store the backup outside the checkout:

```sh
(
  umask 077 &&
  unset COMPOSE_FILE &&
  backup_dir="$HOME/hourmere-backups/$(date -u +%Y%m%dT%H%M%SZ)" &&
  mkdir -p "$backup_dir" &&
  compose_services=$(docker compose config --services) &&
  if printf '%s\n' "$compose_services" | grep -qx handshake; then
    docker compose stop handshake &&
    install -m 600 Caddyfile.custom-domains "$backup_dir/Caddyfile.custom-domains" &&
    install -m 600 haproxy.custom-domains.cfg "$backup_dir/haproxy.custom-domains.cfg"
  fi &&
  if printf '%s\n' "$compose_services" | grep -qx worker; then
    docker compose stop worker
  fi &&
  docker compose stop app proxy &&
  docker compose exec -T db pg_dump -U hourmere -d hourmere -Fc > "$backup_dir/hourmere.dump" &&
  install -m 600 .env "$backup_dir/.env" &&
  install -m 600 Caddyfile "$backup_dir/Caddyfile" &&
  git rev-parse HEAD > "$backup_dir/commit" &&
  docker compose cp proxy:/data "$backup_dir/caddy-data" &&
  docker compose cp proxy:/config "$backup_dir/caddy-config" &&
  ./scripts/compose-up.sh -d --wait &&
  printf '%s\n' "$backup_dir"
)
```

The chained commands stop on failure, and the subshell leaves your operator shell open.
The final line prints the backup directory after a successful restart. Check that the
backup succeeded before continuing. In plain mode, keep the separate worker
stop above. Replace `docker compose stop app proxy` with `docker compose stop app`
and omit both proxy-copy commands. A dump exports one database, not cluster roles. Keep
successful copies encrypted off-host, set a retention schedule (for example, seven daily
and four weekly copies), monitor backup failures and periodically test a restore. PostgreSQL
volumes are persistent storage, not a backup.

If backup fails after stopping the app, proxy, handshake listener or worker and before the final restart,
those services remain stopped. A failed restart may leave some services unhealthy.
Inspect the failed command and partial backup, fix the cause, then resume the existing
deployment from its checkout:

```sh
unset COMPOSE_FILE && ./scripts/compose-up.sh -d --wait
```

Treat the partial backup as incomplete and take a new successful backup before continuing.

Set `backup_dir` to the chosen backup directory before running the restore commands; the
backup block keeps its variables inside its subshell.

To test restoration, clone a separate checkout, use the backed-up revision and secrets,
and select a **new, unused** project name so Compose creates a fresh database volume;
`hourmere-restore` below is an example. Keep the original deployment running and start only
the restore project's database. Before even this database-only start, choose a free ingress
subnet and change all three proxy network settings: Compose can create the declared
networks even when only `db` is targeted. The example below uses `172.30.64.0/28`; confirm
that it does not overlap any host, Docker or VPN network before using it.
This avoids the default custom-domain handoff network. Recheck the reserved
approval address and the handoff subnet before any future opt-in.

Prepare the commands **before running the block**. The rewrite drops custom
overlays. Adjust its `END` line to include your private recovery overlay after
the selected files. In plain mode remove `:docker-compose.proxy.yml` there,
omit the proxy network settings and select a free host port. Use a private
parent directory. A checkout created under `umask 077` can leave the image’s
unprivileged user unable to read source files. The clone and checkout below use `022`
only for public source. Keep secrets and backups private.

中文：非代理模式备份也要先停止独立的 `worker`，再停止 `app`。恢复前先修改下方
命令，使用全新的项目名和卷。在 `END` 行重新追加私有恢复配置，非代理模式还要
移除代理配置并选择空闲端口。避免与原入口和握手网段冲突，重新启用前核对审批地址。
请在私有父目录中操作，仅检出公开源码时使用
`umask 022`，以免镜像内的非特权用户无法读取源码。密钥和备份仍须限制访问。

```sh
(umask 022 && git clone https://github.com/hourmere/hourmere.git hourmere-restore)
cd hourmere-restore
(umask 022 && git checkout --detach "$(cat "$backup_dir/commit")")
install -m 600 "$backup_dir/Caddyfile" Caddyfile
install -m 600 "$backup_dir/.env" .env
umask 077
env_update=$(mktemp .env.update.XXXXXXXX)
awk '
  /^COMPOSE_FILE=/ {
    selection = $0
    sub(/[[:space:]]+#.*$/, "", selection)
    if (selection ~ /[=:"\047]docker-compose\.worker\.yml([:"\047[:space:]]|$)/)
      worker = ":docker-compose.worker.yml"
  }
  !/^(COMPOSE_PROJECT_NAME|COMPOSE_FILE|APP_IMAGE|PROXY_SUBNET|PROXY_IP|PROXY_DYNAMIC_RANGE|DATABASE_URL|CUSTOM_DOMAINS_ENABLED)=/ { print }
  END { print "COMPOSE_FILE=docker-compose.yml:docker-compose.proxy.yml" worker }
' .env > "$env_update"
cat >> "$env_update" <<'EOF'
COMPOSE_PROJECT_NAME=hourmere-restore
CUSTOM_DOMAINS_ENABLED=false
APP_IMAGE=hourmere:restore
PROXY_SUBNET=172.30.64.0/28
PROXY_IP=172.30.64.2
PROXY_DYNAMIC_RANGE=172.30.64.8/29
EOF
chmod 600 "$env_update"
mv "$env_update" .env
unset COMPOSE_FILE COMPOSE_PROJECT_NAME APP_IMAGE CUSTOM_DOMAINS_ENABLED
docker compose up -d --wait db
docker compose exec -T db \
  pg_restore -U hourmere -d hourmere --exit-on-error --single-transaction < "$backup_dir/hourmere.dump"
docker compose exec -T db \
  psql -U hourmere -d hourmere -Atc 'SELECT count(*) FROM auth."user";'
```

**Before starting any app or worker**, follow [Replay deletion exclusions](#replay-deletion-exclusions) below after checking the restored Compose selection.
If custom domains have ever been enabled, also [invalidate restored domain
state](#restore-domain-state-before-startup), even with no exclusions.
Restore the current holds from a separate inventory. Keep the main-only selection
and the switch off. Check both saved custom proxy files before a future opt-in.

恢复曾启用自定义域名的实例时，启动前还须[作废旧审批](#restore-domain-state-before-startup)，
即使没有删除排除记录也要处理。另行恢复最新封锁名单，保留单主站配置及关闭的总开关。

Restore the saved host `Caddyfile` before creating the proxy so operator customizations are
preserved; the `/config` volume does not contain this bind-mounted source file. For older
backups without a saved `Caddyfile`, recover the operator's copy separately before continuing.
Use the checked-out revision's file only if the deployment never customized it.

The separate `APP_IMAGE` tag also prevents restore builds from replacing the original deployment's
local image tag. Compare the count with your expected account data, and inspect other
expected records privately. Persisting `COMPOSE_PROJECT_NAME=hourmere-restore` ensures later
backup, upgrade and log commands in this checkout target the restored project too. These
assignments also work with backups from before the deployment settings existed, provided
the selected source revision contains [`Caddyfile`](https://github.com/hourmere/hourmere/blob/main/Caddyfile) and [`docker-compose.proxy.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.proxy.yml). If the
backup commit predates this kit, select a reviewed newer revision containing these files
instead of that old commit before using the HTTPS commands; startup will apply its pending
migrations, so retain the original dump for rollback. The rewrite preserves only the exact
`docker-compose.worker.yml` filename in a `COMPOSE_FILE=` assignment, including setup's
quoted values. It does not recognise `./docker-compose.worker.yml` or
`export COMPOSE_FILE=` forms. Before running the rewrite, replace those forms with the
complete quoted line for your deployment shown under [Run workers separately](#run-workers-separately).
For backups with a separate worker, verify the rewritten selection before starting any app
or worker. For plain mode, remove both proxy-verification lines and the trailing `&&` on
the worker-verification failure-message line, since the worker check becomes the final
command:

```sh
(
  unset COMPOSE_FILE COMPOSE_PROJECT_NAME APP_IMAGE CUSTOM_DOMAINS_ENABLED &&
  compose_services=$(docker compose config --services) &&
  { printf '%s\n' "$compose_services" | grep -qx worker ||
    { echo "Worker service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  { printf '%s\n' "$compose_services" | grep -qx proxy ||
    { echo "Proxy service is missing; check COMPOSE_FILE before continuing."; exit 1; }; }
)
```

Continue only if verification succeeds. For a plain-mode restore, replace the whole line
with `COMPOSE_FILE='docker-compose.yml:docker-compose.worker.yml'` when a separate worker
was selected, or `COMPOSE_FILE='docker-compose.yml'` otherwise, and omit the Caddy steps.
Keep any additional custom overlays within the quotes. Do not start the restored app or
workers for a drill until SMTP, provider credentials and outbound webhooks
have been isolated: restored queued jobs can otherwise send duplicate messages or modify
real calendars. Never restore over a running app, and never delete a production `db-data`
volume as an upgrade or troubleshooting step.
After isolating the drill, verify deletion replay as described below.

For actual recovery, take the old deployment offline before reusing its hostname/ports.
Use the backed-up secrets and revision with the new persisted deployment settings above.
Do not overwrite the prepared `.env` again. Restore the database as above and complete
the replay checks before restarting services.

### Replay deletion exclusions

For purge alerts, emergency commands and the backup expiry drill on both deployments,
see the [deletion operator guide](https://github.com/hourmere/hourmere/blob/main/docs/deletion-operator.md).

**Keep the site, ingress and all job runners offline.** If deletion has ever been
enabled, verify the current exclusion inventory independently of the restored
dump. A backup taken before a request can contain both the account and queued
work. Restore PostgreSQL and its pg-boss queues together. Never replace the
inventory with one from the date of the backup. Reconcile requests and
cancellations since the snapshot separately. Pending requests may have no
exclusion yet. Keep services offline if any change is unaccounted for.

Before rollout, provision a durable shared directory outside database backups
and deployment checkouts. Restrict it to the service UID (mode 0700). Mount
the same directory read-write on each worker and the offline recovery container
using a private Compose overlay. Set `DELETION_EXCLUSION_DIRECTORY` to its
absolute container path. Include the overlay again after restoring Compose
settings. The filesystem must support hard links and durable file and directory
sync. Each encrypted `.excluded` file has a private receipt as its name. Protect
the directory, its separate disaster-recovery replica and the receipt inventory.
Keep the original `BETTER_AUTH_SECRET` and `PUBLIC_URL` available for replay.
Verify key and inventory recovery before any secret rotation.

Compare the files with the independently secured list of issued exclusions.
Investigate any discrepancy, unreadable entry or unexpected empty inventory
before proceeding. With entries present, use a reviewed server image containing
migration 0217 or later and the deployment's deletion-enabled configuration.
For a drill, use a private copy of the current inventory. Mount it read-write
on `app` as well as any separate `worker`. The one-off replay runs as `app`
even when that service normally only serves the web UI. Keep the original
`PUBLIC_URL` for replay and choose a free host `PORT` in plain mode.

From the isolated checkout, use a private terminal with no exported deployment
settings overriding its `.env`. For source installs, run
`unset COMPOSE_FILE COMPOSE_PROJECT_NAME APP_IMAGE CUSTOM_DOMAINS_ENABLED && docker compose build app`
first. Check that only the database and isolated test infrastructure are
running. Stop if the build, migration or replay fails.

```sh
unset COMPOSE_FILE COMPOSE_PROJECT_NAME APP_IMAGE CUSTOM_DOMAINS_ENABLED &&
docker compose run --rm --no-deps app npm run db:migrate &&
docker compose run --rm --no-deps app node apps/server/src/deletion-replay-cli.ts
```

Enter each exact receipt at the hidden prompt. The command checks the whole
selection before applying it, processes teams first and rechecks the restored
data and queues without sending mail. Require exit 0 and a verified count equal
to the inventory. If a restored lease is still live, wait for expiry and retry.
On any failure keep services offline. Resolve missing keys, recover a consistent
snapshot or follow approved ownership and SCIM detach procedures before retrying.
Never edit request clocks or force completion. Check remaining payment obligations
and provider outcomes separately before reopening. Replayed cancellations can
reconstruct a refund with a different provider key. The command places affected
requested refunds in the failed state for manual reconciliation. Verify the
merchant, original charge and refund history before any further payment action.

Repeat replay before restarting services. Require the same verified count
and check that deleted accounts, teams, bookings and their queued jobs are
absent. In a drill, keep an unrelated booking and a due notification as a
control. After the checks pass, start the isolated services and confirm that
only the control reaches the test inbox.

A pre-request dump has no record of later cancellation deliveries. Replay
reconstructs the cancellations without sending mail. `inspect` can count
these unconfirmed deliveries in `failedCancellationNotices`. Check the
original delivery records before considering any resend.

中文：恢复时保持网站、入口和所有任务进程离线。演练使用最新排除清单的私有副本，
与独立保存的回执逐项核对。待处理的请求可能还没有排除记录，须另行核对备份后
的所有请求和撤销操作。无法核实时保持离线。将目录以读写方式挂载到 `app` 和独立的
`worker`，重放命令使用 `app`。保留原来的密钥和 `PUBLIC_URL`，非代理模式另选
空闲的宿主机端口。在隔离目录中确认 shell 环境没有覆盖恢复项目的 `.env`。
源码部署先清除`COMPOSE_FILE`、`COMPOSE_PROJECT_NAME` 和 `APP_IMAGE`，再运行 `docker compose build app`。
迁移成功后才可重放，在隐藏提示中逐个输入完整回执。任一步骤失败均不得启动服务。

重放两次，确认两次退出码均为 0，核验数量均与清单相符，已删除的账户、团队、
预约及关联任务均不存在。演练时保留一笔无关预约和已到期的通知，启动隔离服务后
确认测试邮箱只收到对照邮件。删除请求前的备份缺少后续投递记录，重放只重建取消
操作，不发邮件。`failedCancellationNotices` 可能包含这些无法确认的投递，
请先核对原始投递记录，避免重复发送。

Keep the existing rotation (seven daily and four weekly copies on Cloud).
Inventory actual dump, snapshot, replica, archive and point-in-time recovery
ages. Confirm each affected copy expires within 720 hours of live completion
and no later than 1,440 hours after the original request. Escalate any overrun.
Only after verifying the last affected copy is gone, remove that receipt's
exclusion from the restricted inventory and replicas. Verify these ages, live
purge timing and an offline restore drill on Cloud and self-hosted deployments
before enabling deletion. Keep the feature off until acceptance is complete.

### Restart after verification

After verification, create the proxy container and copy its saved state into the
new volumes before starting it.

```sh
unset COMPOSE_FILE COMPOSE_PROJECT_NAME APP_IMAGE CUSTOM_DOMAINS_ENABLED
docker compose build
docker compose create proxy
docker compose cp "$backup_dir/caddy-data/." proxy:/data
docker compose cp "$backup_dir/caddy-config/." proxy:/config
compose_services=$(docker compose config --services) &&
docker compose up -d --wait app db &&
if printf '%s\n' "$compose_services" | grep -qx worker; then
  docker compose up -d --wait --no-deps worker
fi &&
docker compose up -d --wait --force-recreate --no-deps proxy
```

Starting app/database and the selected worker explicitly leaves the proxy untouched
until the final command, preserving its restored certificate/data volumes and avoiding
a second restart. The last command briefly restarts only the proxy and binds the restored
host `Caddyfile`, including when the backed-up revision predates the upgrade helper. For plain mode, omit
it and remove the preceding `&&`.

Keep the free `PROXY_SUBNET`, `PROXY_IP` and `PROXY_DYNAMIC_RANGE` selected before the
database restore; overlapping ingress networks cannot coexist. Plain mode omits the proxy
restoration. Verify health, expected data, sign-in and a booking before
reopening traffic. Keep the old volumes and backup until recovery is accepted.

## SSO backup and recovery drill

Before requiring SSO, use the [backup and restore procedure](#back-up-and-restore) on a
test deployment with synthetic teams and users. The full dump includes team policies,
provider configuration sealed with `SSO_ENCRYPTION_KEY`, domain claims, identity links,
recovery enrollment, proofs, delegations, audit events and queued owner notices.
Retain the original `SSO_ENCRYPTION_KEY` and `BETTER_AUTH_SECRET`. Store the key material
in a protected backup separate from the database dump, and keep the backed-up `PUBLIC_URL`,
protocol settings and deployment revision. The operator command can lift enforcement if
the encryption key is lost, but saved provider configuration requires the original key.

Restore into a separate checkout, Compose project and fresh database volume. Before
starting services, isolate traffic and egress, including SMTP, IdPs, webhooks and restored
jobs. Route mail to a test inbox and use a DNS zone controlled by the drill. Use one test
team that requires OIDC, one that requires SAML, and a separate expired domain claim for
the retirement drill. Repeat the access recovery on both enforced teams.

### Recover team access without the IdP

1. Make the test IdPs unavailable. In the restored deployment set `SSO_OIDC_ENABLED=false`
   and `SSO_SAML_ENABLED=false` on both web and worker, then recreate the services. Check
   that `GET /api/v1/instance` reports `ssoOidcEnabled` and `ssoSamlEnabled` as `false`.
   Confirm that personal sign-in still works and existing team enforcement still blocks
   access without a valid SSO proof or delegation.
2. With access to an enrolled owner's Hourmere mailbox, open **SSO recovery** from
   personal settings. Select the team, verify the mailbox and choose **Stop requiring SSO**.
   Confirm that ordinary team sign-in works again and that the previous admission mode
   remains in effect. See the [provider repair procedure](/docs/sso#repair-a-provider-during-recovery)
   for when the IdP can complete a new test.
3. Restore the enforced test state to rehearse loss of all recovery-owner mailboxes.
   The instance operator confirms the deployment and the team's organization UUID,
   then runs this from its Compose checkout with a working job queue.

   ```sh
   docker compose exec app node apps/server/src/sso-operator-recovery-cli.ts TEAM_UUID
   ```

4. `SSO enforcement disabled. Owner notifications queued.` confirms the policy change,
   the system audit event `sso_maintenance.enforcement_disabled` and the queue writes
   committed together. The command advances the policy revision and trust generation,
   invalidating existing SSO proofs and delegations. Admission, providers, domains,
   memberships and recovery enrollment are preserved. Confirm team access by the usual
   sign-in method. With `SMTP_URL`, `MAIL_FROM` and the worker running, verify delivery to
   the current owners' verified mailboxes in the test inbox. A second invocation returns
   `SSO enforcement is already off. No changes made.` with no duplicate audit or notice.
   An unknown UUID or personal organization returns exit code 1. In an actual incident,
   check worker logs for delivery failures and notify owners through your incident process
   if retries are exhausted.

### Retire an expired domain claim

A verified claim stays exclusive after expiry, and the domain recheck worker runs even
when both protocols are off. To rehearse releasing an expired test claim for a different
team, confirm the requesting team's identity and use the old claim's ID and current
generation. Run these server-container operations against the restored deployment.

1. Generate a maintenance TXT challenge.

   ```sh
   docker compose exec app node apps/server/src/sso-domain-retirement-cli.ts challenge OLD_CLAIM_ID EXPECTED_GENERATION REQUESTING_TEAM_ID
   ```

   Give the returned name and one-time value privately to the requesting team's DNS
   administrator. The administrator publishes the TXT record in the drill's DNS zone.
   Keep the challenge response out of logs. If it expires or the value is lost, issue
   another challenge.
2. Once the record resolves from the server, retire the expired claim using the returned
   challenge ID.

   ```sh
   docker compose exec app node apps/server/src/sso-domain-retirement-cli.ts retire CHALLENGE_ID
   ```

   Confirm the old claim is retired and the old team has a `sso_maintenance.domain_retired`
   system audit event. The command checks the expired generation again while it holds the
   domain lock. Retirement records both teams and stores durable notices for the old
   team's owners in the database. It uses configured SMTP to deliver those notices.
3. If the command reports that retirement committed but delivery did not complete, or
   that owner notifications remain pending, check SMTP and retry delivery with the same ID.

   ```sh
   docker compose exec app node apps/server/src/sso-domain-retirement-cli.ts notify CHALLENGE_ID
   ```

   Verify notice delivery and remove the maintenance TXT record. The requesting team must
   use the ordinary domain challenge and verification with a protocol on before it can
   use the domain for SSO. Providers, identities, memberships, policies, proofs and
   delegations never transfer between the two teams.

Both maintenance commands are available in the server container with OIDC and SAML off.
They are instance-operator procedures separate from the REST API, MCP and product CLI.

### 中文说明

强制单点登录前，请用测试部署备份和演练。保存完整数据库、原部署版本、`PUBLIC_URL`、协议设置、
`SSO_ENCRYPTION_KEY` 和 `BETTER_AUTH_SECRET`。将密钥与数据库备份分开保护。在独立的 Compose
项目及新数据库卷中恢复，启动前隔离身份提供方、邮件和其他外部服务。使用测试邮箱及自管 DNS。

分别模拟 OIDC 和 SAML 身份提供方中断。关闭两种协议后，个人空间仍可登录，团队的强制要求
仍生效。已登记的所有者可从个人设置进入**单点登录恢复**，验证邮箱后关闭团队的强制要求。
所有恢复所有者均无法使用邮箱时，实例运维人员可用上述 `sso-operator-recovery-cli.ts` 命令
关闭指定团队的强制要求，并确认旧证明和委托失效、系统审计已写入且当前所有者收到通知。
重复执行不会再写入审计或发送通知。

使用上述 `sso-domain-retirement-cli.ts` 的 `challenge` 和 `retire` 演练过期域名退役。
在自管 DNS 中发布一次性 TXT 记录，确认过期声明退役和系统审计记录。若退役成功但通知未送达，
用同一挑战 ID 执行 `notify`。移除演练 TXT 记录后，请求团队仍须在协议启用时完成普通域名验证。
两项运维命令在两种协议均关闭时也可运行。

## Upgrade and roll back

The November 2026 security update pins the Better Auth family, including its schema
CLI, to 1.7.16. This is the smallest release containing the published November 3
security fixes, including [unverified sign-in email claims](https://github.com/better-auth/better-auth/security/advisories/GHSA-9hm7-xhfp-cx58),
[cached session revocation](https://github.com/better-auth/better-auth/security/advisories/GHSA-fvxx-76fc-893x),
[padded organization roles](https://github.com/better-auth/better-auth/security/advisories/GHSA-c85h-5mrr-mgx4),
[invitations accepted by an unverified account](https://github.com/better-auth/better-auth/security/advisories/GHSA-fmh4-wcc4-5jm3)
and [email-change links after an address changes hands](https://github.com/better-auth/better-auth/security/advisories/GHSA-hwq2-v29r-p69r).
Hourmere already requires a verified email before an invitation can be accepted, and it
does not enable email changes, so the last two were blocked or do not apply.
It requires no new database migration. Use the upgrade procedure below to rebuild
and restart every application role. Hourmere stores sessions in PostgreSQL and does
not enable Better Auth secondary storage or cookie caching, so there is no session
cache to migrate or clear.

Both sign-in providers now reject false email-verification claims encoded as strings.
Microsoft users whose provider does not confirm their address must use
an email link or configure the verified email claims described in
[configuration](/docs/configuration). Social token and signing-key requests now reject
HTTP redirects; provider/proxy endpoints must return their response directly.
Malformed MCP client-metadata responses return `invalid_client`. Better Auth also
restricts pending-invitation listing to roles allowed to manage invitations;
Hourmere retains its existing owner/admin management and member-only invitation policy.
The [upstream release notes](https://github.com/better-auth/better-auth/releases/tag/v1.7.16)
cover plugins that Hourmere does not enable.

Read the intended release's changes and take the backup above first. Record the current
branch name or tag before upgrading, alongside the backup's saved commit, and preserve
its `.env`, host `Caddyfile` customizations and Caddy state. Use
`git branch --show-current` for a branch, or `git describe --tags --exact-match` for a tag,
so a checkout-only rollback can return to that named revision without relying on a bare commit.
For 1.0 and later, check out the intended release tag
rather than following `main`: replace `vX.Y.Z` in the commands below with the reviewed tag.
No stable release has been published yet; these are the upgrade steps for future releases.
Keep tracked Compose files unchanged and preserve the worker selection in `.env` so the
upgrade rebuilds/recreates any separate worker. If starting from a pre-1.0 checkout, read
[its migration notes](#upgrading-from-a-pre-10-checkout) before either sequence.

Use `./scripts/compose-up.sh` in the commands below. Each invocation computes a fresh
SHA-256 of the selected file (normally the root `Caddyfile`) and supplies it to the proxy's Compose label. If the
content changed, Compose recreates the proxy and its single-file bind mount points at the
current file, whether Git replaced it or an operator edited it in place. The proxy has a
brief restart during that recreation; unchanged content does not restart it. Other
services follow Compose's usual update behavior. The helper leaves the file untouched;
retain customizations and the global privacy filter when reconciling upstream changes.
Direct `docker compose up` does not update the digest.

For operators upgrading from a release without this fix, check that the running proxy
sees the current host file by comparing the two hashes below (on macOS, use
`shasum -a 256 Caddyfile` for the host command):

```sh
sha256sum Caddyfile
docker compose exec -T proxy sha256sum /etc/caddy/Caddyfile
```

The hashes must match. If they differ, run the following from the deployment checkout,
then repeat the comparison. This briefly restarts only the proxy and also works on older
revisions without the helper:

```sh
unset COMPOSE_FILE && docker compose up -d --wait --force-recreate --no-deps proxy
```

Scoped API keys require all key-authenticating processes to use the new code. Stop every
old web/all/worker and other old process that can authenticate or write keys before
migration, then restart all roles with the new version. **Do not run old and new servers
side by side once scoped keys exist:** old code treats scoped keys as full access.
Follow backup/restore for rollback; do not simply restart an old binary against scoped
keys or rewrite them to `full`. See [API keys](/docs/api-keys#upgrade-safely).

### Upgrading existing booking widgets

Keep `EMBED_ALLOWED_ORIGINS` as it is. Self-hosted installations and Cloud spaces
without a plan keep the same allowed websites and framing headers. No space setup or
snippet changes are needed. Each approved widget response still names just its parent
origin in CSP `frame-ancestors`. Ordinary booking pages still refuse framing.

Before assigning a Cloud plan, record which sites need each booking link. A space
with no saved list starts with embedding blocked, even on Free. After assignment,
a verified owner or admin can [allow those sites](/docs/embedding#allow-websites-for-a-cloud-space)
under **Booking embeds** in **Personal settings** or **Team settings**. Check each widget on its parent site.

中文：升级时保留原有的 `EMBED_ALLOWED_ORIGINS`。自托管实例和未分配套餐的云端空间
沿用原来的来源列表和嵌入安全响应头，无需重新设置或更换嵌入代码。首次分配云端套餐
（包括 Free）前，请记下每个预约链接所需的网站。空间列表默认为空，禁止嵌入。
分配后由已验证的所有者或管理员在**个人设置**或**团队设置**的**嵌入预约页面**中添加来源，并逐站验证。

### Check legacy series booking addresses

Before upgrading, check whether a personal profile uses the handle `series` and has an
event with the slug `manage`. The handle `series` is now reserved for new claims. An
existing profile keeps its handle, but the series management page takes precedence at
`/series/manage`, making that event unreachable on the web. Change the event slug and
share its new booking link before upgrading. The route takes precedence even when new
series admission is off.

Upgrades with `RECURRING_BOOKINGS_ENABLED` unset or empty use the release default, currently
`false`. Existing Compose installations can keep their private `.env`; freshly generated
files include an empty setting. See [recurring bookings for self-hosters](/docs/recurring-bookings#self-hosters)
for operating the admission switch.

### Drain calendar replies before migration 0223

If you have enabled reply processing, pause forwarding and let workers finish pending
replies before upgrading. Stop all old web and worker processes. Start every role with
the same settings. Pending mail from before migration 0223 has no enablement generation,
so new workers discard it without recording replies or notifying hosts. Starting any
role with processing disabled also revokes the current generation. Re-enabling starts a
new one and cannot recover that queued mail.

如果已开启日历回复处理，升级至迁移 0223 前请暂停转发，等待后台处理完待处理邮件。
停止全部旧版 Web 和后台进程，再以相同配置启动所有角色。旧版邮件没有启用代次，升级后
不会写入回复或通知主持人。任一角色以关闭状态启动也会撤销当前代次，重新启用无法恢复旧代次的排队邮件。

### Disable calendar reply ingress for migration 0214

Before a rolling upgrade across migration 0214, pause any live forwarding and hold incoming
replies at the receiving adapter. Apply `CALENDAR_REPLIES_ENABLED=false` to every running
instance before the migration. It requires `next_attempt_at` on spool rows with an encrypted
payload, and old ingress processes omit it. Once every app and worker process has upgraded,
you can re-enable ingress and replay held mail.

### Resolve team address collisions (migration 0194)

Migration 0194 requires team addresses to be unique regardless of case. If existing
addresses collide, the migration rolls back and reports the conflicting organization IDs.
With `AUTO_MIGRATE=true` (the Compose default), startup stops until the collision is fixed.

**Before upgrading**, run this read-only query in the Hourmere database. Each row lists
the stored addresses in one collision group and their corresponding organization IDs in
the same order. An empty result means there are no case collisions.

```sql
SELECT lower(slug COLLATE pg_catalog.pg_unicode_fast) AS folded_slug,
       array_agg(id ORDER BY id) AS organization_ids,
       array_agg(slug ORDER BY id) AS addresses
FROM auth.organization
GROUP BY lower(slug COLLATE pg_catalog.pg_unicode_fast)
HAVING count(*) > 1
ORDER BY folded_slug;
```

On the old version, if the team address editor is available, open **Settings → Team profile**
(**Team details** on some builds) and change one team's public address
per colliding pair. If a group has more than two teams, change all but one. If the old
version has no address editor, use the stopped-app SQL procedure below before upgrading.
Run the query again and confirm it returns no rows.

**If the upgrade already stopped at migration 0194**, stop the app and every separate
worker, including any on other hosts. With Compose, run `docker compose stop app` and,
if configured, `docker compose stop worker`. Keep PostgreSQL running and connect to the
Hourmere database. For each team you need to rename, substitute its organization ID and
its new address in this statement.

```sql
UPDATE auth.organization SET slug = '<new>' WHERE id = '<id>';
```

Choose an address that is unused across all organizations regardless of case. Use 1–64
characters drawn from ASCII lowercase letters (`a`–`z`), digits (`0`–`9`), and hyphens (`-`).
Start and end with a letter or digit, and avoid reserved names such as `admin` and `sign-in`.
Confirm each update changes exactly one row and the read-only query returns no rows.
Restart the upgraded app and workers. With automatic migrations enabled, migration 0194
reruns cleanly on startup. If you run migrations manually, rerun them before restarting.

The renamed team's published links change. Replace links and embeds that use its old
address.

### Single-container upgrade

The app keeps the default `all` role. From the deployment checkout:

```sh
(
  git fetch --tags &&
  git checkout vX.Y.Z &&
  unset COMPOSE_FILE &&
  compose_services=$(docker compose config --services) &&
  { ! printf '%s\n' "$compose_services" | grep -qx worker ||
    { echo "This deployment runs a separate worker; use the separate-worker upgrade."; exit 1; }; } &&
  { printf '%s\n' "$compose_services" | grep -qx proxy ||
    { echo "Proxy service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  docker compose pull proxy db &&
  docker compose stop app &&
  ./scripts/compose-up.sh -d --build --wait &&
  curl --retry 20 --retry-delay 3 --retry-all-errors --fail https://hourmere.example.com/api/health
)
```

If a guard, `docker compose pull` or `docker compose stop` fails after checkout,
return with `git checkout <previous branch or tag>` using the recorded name **only before
the new-version `docker compose up` command runs**. Complete this rollback with the
[pre-start recovery block](#checkout-only-recovery-before-startup) below, including its
proxy recreation, even if the app and worker were never stopped.
If you need to roll back after attempting that `up`, follow
[Back up and restore](#back-up-and-restore) even if startup fails. A new app or worker may
already have applied migrations; old code against the new schema is unsafe.

### Separate-worker upgrade

From the deployment checkout, verify both the worker and the bundled HTTPS proxy before
stopping the old app and worker:

```sh
(
  git fetch --tags &&
  git checkout vX.Y.Z &&
  unset COMPOSE_FILE &&
  ./scripts/enable-worker.sh &&
  compose_services=$(docker compose config --services) &&
  { printf '%s\n' "$compose_services" | grep -qx worker ||
    { echo "Worker service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  { printf '%s\n' "$compose_services" | grep -qx proxy ||
    { echo "Proxy service is missing; check COMPOSE_FILE before continuing."; exit 1; }; } &&
  docker compose pull proxy db &&
  docker compose stop app worker &&
  ./scripts/compose-up.sh -d --build --wait &&
  curl --retry 20 --retry-delay 3 --retry-all-errors --fail https://hourmere.example.com/api/health
)
```

If a guard, `docker compose pull` or `docker compose stop` fails after checkout,
return with `git checkout <previous branch or tag>` using the recorded name **only before
the new-version `docker compose up` command runs**. Complete this rollback with the
[pre-start recovery block](#checkout-only-recovery-before-startup) below, including its
proxy recreation, even if the app and worker were never stopped.
If you need to roll back after attempting that `up`, follow
[Back up and restore](#back-up-and-restore) even if startup fails. A new app or worker may
already have applied migrations; old code against the new schema is unsafe.

Git does not undo [`enable-worker.sh`](https://github.com/hourmere/hourmere/blob/main/scripts/enable-worker.sh)'s private `.env` edit. Before checking out the prior
revision, restore only the pre-upgrade `COMPOSE_FILE` assignment from the saved private
`.env` (remove the assignment if it was absent), preserving the proxy/custom overlays
and other current settings. If a worker was already selected before the upgrade, keep
that selection.

### Checkout-only recovery before startup

In the supplied Compose files, `AUTO_MIGRATE=true` runs application and pg-boss migrations
at process startup for every role (`all`, `web` and `worker`), not during `pull` or `stop`;
there is no separate migrate service. The separate worker uses the same server entry point
and can migrate as soon as it starts, including before the web app during `up`. A separately
started new-version worker, `npm run db:migrate` or a custom migration job can migrate earlier;
if any has started, use [Back up and restore](#back-up-and-restore) even before this Compose `up`.

For a pre-start failure, if the app or worker was already stopped (including a partial
`stop` failure), bring the old version back with the block below after restoring the
pre-upgrade `COMPOSE_FILE` selection as described above. Replace `PREVIOUS_BRANCH_OR_TAG`
with the recorded name. Run the block even if no service was stopped: checkout can replace
the host Caddyfile while the running proxy still holds its old inode. The block uses the
existing old application image; do not add `--build` or pull an application image during
this recovery. The subshell clears an inherited `COMPOSE_FILE` so Compose reads the
restored selection from `.env`, and a failed checkout prevents startup.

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
data volumes are preserved. The explicit final proxy recreation works even if the old
revision has no upgrade helper, and briefly interrupts HTTPS while binding that revision's actual host `Caddyfile`. For
plain mode, omit the final command and remove the preceding `&&`.

For plain mode, remove both lines of the proxy verification before pasting either
sequence, pull only `db`, and use your deployment's health URL.

No public image can currently be pulled as a substitute for building the source.
Plain mode pulls only `db`. Caddy is pinned to the `2.11` minor line (`caddy:2.11-alpine`),
and PostgreSQL to major 18 (`postgres:18-alpine`): pulling refreshes their patch/security
updates, then `up` recreates affected containers. Review Caddy releases and deliberately
test newer minor versions before updating that pin; review PostgreSQL release notes before
patch updates, and plan a separate database migration for a future major upgrade. Container
image updates are separate from host apt updates. Rebuild any separate worker too.

**Before starting a version whose migrations drop columns, stop every old app and worker
process**, including processes on other hosts or outside this Compose project. The sequences
above stop the Compose roles before new startup migrations; stop separately managed
processes explicitly before the new app or a manual migration runs. Restart every role with
the same upgraded code after migration; do not run old and new versions together across a
column drop.

Future column removals use two phases: release N stops writing the column, and release N+1
drops it. Review each release's migration and upgrade notes even with this policy; schema
downgrade remains unsupported.

`AUTO_MIGRATE=true` applies pending application and job migrations on startup; applied
migrations have checksums and must not be edited. Keep the same secrets across upgrades.
PostgreSQL password changes in `.env` do not change an already-initialized database role's
password.

Schema downgrade is not automatic. An old application image may not work against the new
schema. After new-version startup or an earlier migration, stop all app/worker processes
and restore the pre-upgrade database
into a fresh volume, restore its original revision and configuration, then verify the result
before switching traffic back. Recovery loses writes made after that backup; decide your
maintenance window and recovery plan before upgrading.

### Upgrading from a pre-1.0 checkout

Before moving an early `main` checkout to a release tag, check the historical migration
notes below. To continue tracking pre-1.0 `main` instead, replace `git fetch --tags` and
`git checkout vX.Y.Z` in the appropriate guarded sequence with `git pull --ff-only`;
retain the remaining verification, stop, build and health steps.
For a failed main-tracking update, the backup's saved commit identifies the exact pre-upgrade
revision: `git pull` advances `main`, so its branch name alone does not undo the update.
Apply the same checkout-only limit above; otherwise use backup/restore. If rollback leaves
this `main`-tracking checkout detached, run `git switch main` before the next upgrade so
`git pull --ff-only` works.

**Migration 0040 requires stopping all old senders to enforce the mail budgets.** Build
first, stop every old `web`, `all` and `worker` process (including any on other hosts), then
start all roles with the upgraded code: build → stop app (and any separate worker) → up.
With Compose, run `docker compose build`, `docker compose stop app`,
`docker compose stop worker` if configured, then `./scripts/compose-up.sh -d --wait`.
Leave PostgreSQL running. With `AUTO_MIGRATE=true`, the first new process applies
`0040_notification_mail_limits.sql` on startup. Mixed old/new processes are
schema-compatible during the switch: old inserts default to `outcome = 'sent'` and NULL
`suppression_reason`, and old reads filter `outcome = 'sent'`. Old workers would still send
without being counted or enforcing the new limits, so all old senders must stop before
new processes start. The unchanged backfill counts legacy sends toward the instance cap,
but their old hashes do not match the new keyed recipient counters; that recipient-window
gap lasts at most 24 hours, and ledger rows are purged after two days. See
[email abuse controls](/docs/notifications#email-abuse-controls).

**Migration 0039 requires stopping all old processes; do not use a rolling deployment.**
Before any new process applies `0039_calendar_busy_all_day_dates.sql`, stop every old `web`,
`all` and `worker` process, including any on other hosts. With Compose, run
`docker compose stop app` and, if the separate worker is configured, `docker compose stop worker`.
Leave PostgreSQL running, then start every role with the upgraded code and let Google
calendar re-sync complete before relying on affected hosts' availability. With
`AUTO_MIGRATE=true`, the first new process applies the migration on startup. Snapshot
version 2 makes mixed versions fail closed for affected hosts; round-robin pools can still
offer fresh slots from other hosts. See the
[Google busy-time upgrade notes](/docs/google-calendar#busy-time-and-recurring-event-synchronization).

**Migration 0038 requires stopping all old processes; do not use a rolling deployment.**
Before any new process applies `0038_booking_ical_identity.sql`, stop every old `web`, `all`
and `worker` process, including any on other hosts. With Compose, run
`docker compose stop app` and, if the separate worker is configured, `docker compose stop worker`. Leave
PostgreSQL running, then apply the migration and start every role with the new code. With
`AUTO_MIGRATE=true`, the first new process applies the migration on startup. See the
[calendar identity migration notes](/docs/notifications#identity-and-recipients).

Migration `0037_conference_pending_timeout.sql` is the project's first column drop:
old versions still write the removed `booking_conferences.retry_conference` column.
Stop every old app and worker before it runs, then restart every role with the upgraded
code. See the [0037 migration notes](https://github.com/hourmere/hourmere/blob/main/packages/db/migrations/0037_conference_pending_timeout.md).

**If you uncommented the old worker block in [`docker-compose.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.yml), migrate it before
changing revisions.** Those tracked edits make `git pull --ff-only` refuse the upgrade
and can prevent checking out a release tag. If your checkout already has
[`scripts/enable-worker.sh`](https://github.com/hourmere/hourmere/blob/main/scripts/enable-worker.sh), run it first. Otherwise replace or add the
complete `COMPOSE_FILE` line in `.env` before restoring the tracked file. For bundled HTTPS:

```dotenv
COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml:docker-compose.worker.yml'
```

For plain mode:

```dotenv
COMPOSE_FILE='docker-compose.yml:docker-compose.worker.yml'
```

Keep any additional custom overlays within the quotes. Then restore the tracked Compose
file before changing revisions:

```sh
git restore docker-compose.yml
```

Restoring the Compose file without selecting the worker overlay leaves the old worker
container orphaned on the old image, and the app may remain web-only if `.env` still sets
`HOURMERE_ROLE=web`. Select the overlay before restoring so the upgrade recreates both
services on the new image. Installations already using the tracked overlay skip this legacy
restoration step.

## Logs, health and host hardening

Use `docker compose ps`, `docker compose logs --tail=100 app`,
`docker compose logs --tail=100 proxy` and `docker compose logs --tail=100 db` for service
status and startup failures. `docker compose logs -f app` follows app/jobs output. Do not
share log-email links or secrets. The health URL is `GET /api/health` on the public origin;
verify it after deployments and monitor failures externally.

Use [Troubleshooting](/docs/troubleshooting) for email/worker failures, Caddy certificates,
AAAA records and unsupported connection poolers.

On Linux, Caddy's quic-go may warn about small UDP buffers for HTTP/3. The
[quic-go guidance](https://quic-go.net/docs/quic/optimizations/#udp-buffer-sizes) recommends
raising the host's receive/send maxima (keep any already higher values):

```sh
sudo sysctl -w net.core.rmem_max=7340032 net.core.wmem_max=7340032
```

These changes last until reboot; persist them in the host's sysctl configuration if needed.

A startup error about `hourmere.*` settings usually means a connection pooler stripped
PostgreSQL startup options. Connect directly to PostgreSQL; PgBouncer is unsupported. The
database is needed at startup even with `AUTO_MIGRATE=false`. Repeated restarts do not fix
incorrect secrets, SMTP settings or a missing worker; consult the
[configuration reference](/docs/configuration).

On Ubuntu 24.04, allow SSH before enabling the firewall. For the standard SSH port:

```sh
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
sudo ufw status verbose
```

Allow your actual SSH port instead if it differs from the OpenSSH profile. Mirror these
rules in the VPS/network firewall. [Docker-published ports bypass ufw rules](https://docs.docker.com/engine/install/ubuntu/);
the supplied proxy configuration therefore publishes only 80/tcp, 443/tcp and 443/udp.
Keep app/database ports unpublished and verify them from another machine. Restrict SSH
source addresses when practical.

Verify a second key-based SSH session works before changing authentication. Keep the
current session open. Create `/etc/ssh/sshd_config.d/00-hardening.conf`:

```sh
sudo tee /etc/ssh/sshd_config.d/00-hardening.conf >/dev/null <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
EOF
sudo sshd -t
sudo systemctl restart ssh
```

Run the restart only after `sshd -t` succeeds, then verify a new key-based login.
The `00-` prefix sorts before `50-cloud-init.conf`: [OpenSSH uses the first value for
most settings](https://ubuntu.com/server/docs/openssh-server/). Root key login remains
possible; use a regular sudo account for routine administration.

Ubuntu 24.04 normally has unattended security upgrades enabled. Verify the machine's
policy and timers (`systemctl list-timers 'apt-daily*'`), especially on minimal/cloud images.
Docker's apt repository is absent from `Unattended-Upgrade::Allowed-Origins` by default.
To opt into automatic Docker package updates, confirm its Origin/Suite in the locally
downloaded `InRelease` metadata (normally `Docker` / `noble`) and add:

```sh
sudo tee /etc/apt/apt.conf.d/52unattended-upgrades-docker >/dev/null <<'EOF'
Unattended-Upgrade::Allowed-Origins {
    "Docker:${distro_codename}";
};
EOF
sudo unattended-upgrade --dry-run --debug
```

Review the dry run and plan service restarts/reboots. See Ubuntu's
[automatic update policy and origin configuration](https://ubuntu.com/server/docs/how-to/software/automatic-updates/).
This updates host packages; refresh container images through the upgrade procedure above.

Use `sudo docker …` unless your deployment account is already authorized for Docker.
Membership in the [docker group grants root-level privileges](https://docs.docker.com/engine/install/linux-postinstall/),
including access to container secrets; grant it only to trusted administrators. Keep `.env`
mode `600` and maintain tested off-host backups. Before admitting public traffic, configure
real SMTP, claim the first account, review signup policy and check health, sign-in and a
booking through the HTTPS hostname.

## Handle calendar replies

Hourmere sends invitations with `RSVP=FALSE` and has no automatic two-way calendar sync.
Gmail can still offer Yes/No/Maybe and send replies to the pinned calendar organizer,
normally `MAIL_FROM` for new bookings. Older bookings keep their original organizer, which may be
the host's mailbox. Reply-To controls ordinary email replies, not calendar responses.
Declining in a calendar never cancels the booking. Automatic reply processing is off by
default. Only eligible new bookings on a [configured instance](#stage-a-cloudflare-email-worker)
can show [RSVP status and notify current hosts](/docs/notifications#email-headers-mime-and-replies).

Keep `MAIL_FROM` monitored. Archive incoming calendar replies, identify the booking and
contact the actual host manually. Ordinary replies from invitees and guests of collective
bookings also arrive there: those emails carry no host address or Reply-To. Cancel only through an explicit action in Hourmere;
receiving a calendar reply does not change booking status.

For an instance with **one fixed host**, a mail-provider filter may forward a copy of calendar
replies to that host. Verify the destination, choose conditions tested against real replies,
retain the original and monitor forwarding failures. If other private or support mail shares
the mailbox, forward only reliably classified replies or sort them manually. Whole-mailbox
forwarding is suitable only for a dedicated invitation mailbox or a host authorized to
receive everything in that mailbox.

For example, in [Zoho Mail's filter-based forwarding settings](https://www.zoho.com/mail/help/email-forwarding.html),
open **Settings → Filters → New Filter**, set the tested conditions and select **Forward to**
with the verified host address. Save the filter and keep the original message. For dedicated
whole-mailbox forwarding, open **Settings → Mail Accounts → Forwards** and leave
**Delete original email copy after forwarding** unchecked; this setting belongs to the
whole-mailbox forwarding page.
Monitor forwarding health; Zoho can disable forwarding after repeated delivery failures.

Test accept, tentative and decline, then a reply after
rescheduling: each should reach the host and remain archived, while Hourmere stays confirmed
until explicitly cancelled. Subject prefixes vary by client and language, so a subject filter
alone cannot guarantee complete calendar-reply detection or decline-only forwarding.

This does not work as general routing for multi-host instances: mailbox rules cannot map a
calendar UID to the booking's actual host(s). Names, subjects and senders are unreliable;
forwarding everything to every host exposes other bookings. Use monitored manual handling
instead. Forwarding lets a person read the reply; it does not sync attendance into their
calendar or make them the organizer.

### Stage a Cloudflare Email Worker

Hourmere Cloud reserves `hourmere.app` for calendar replies. Self-hosters can use a dedicated
domain they control. Complete these steps on a staging instance with controlled test accounts
before setting `CALENDAR_REPLIES_ENABLED=true` in production. Keep the manual procedure
above for replies that Hourmere cannot record. Gmail responses were recorded in tests with
real clients, Apple Calendar replies are ignored and Outlook has not been tested.

1. Configure SMTP and the [calendar reply settings](/docs/configuration#email-and-registration) on the test
   instance. Set `CALENDAR_REPLY_DOMAIN` to the receiving domain. Confirm that the receiver
   supplies a trustworthy topmost `Authentication-Results` header before setting
   `CALENDAR_REPLY_TRUSTED_AUTHSERV_ID`.
2. From the checkout, run `cd tools/calendar-reply-email-worker` and `npm ci --ignore-scripts`.
   Authenticate Wrangler to your Cloudflare account. Set `HOURMERE_INGRESS_URL` under
   `vars` in `wrangler.jsonc` to the final HTTPS endpoint on your test server, for example
   `https://hourmere.example.com/api/inbound/calendar-replies`.
3. Run `npx wrangler secret put CALENDAR_REPLY_INGRESS_SECRET` and enter the test server’s
   current ingress secret at the prompt. Run `npx wrangler deploy` for the default forward
   mode. Enable replies only on the prepared test instance. A disabled endpoint returns
   `404` and the Worker drops the delivery. A missing or malformed HTTPS URL or secret
   causes a temporary failure so the sender can retry. A validly formatted secret that
   differs from the server’s causes a `401` and the Worker drops the delivery.
4. Enable Cloudflare Email Routing on the dedicated domain and review its DNS changes.
   Set the catch-all action to **Send to a Worker** and choose `hourmere-calendar-replies`.
   A catch-all includes unrelated mail. To narrow the rule, enable subaddressing and
   route `rsvp` instead. Check that the envelope retains the complete `+token`, including
   when the visible To header differs.

For controlled sample collection before forwarding, follow the
[Phase A capture instructions](https://github.com/hourmere/hourmere/blob/main/docs/calendar-replies.md#reference-cloudflare-email-worker).
Use a separate capture Worker, a private R2 bucket with seven-day expiration and an
independent encryption key. Capture never sends mail to the app.

中文：Hourmere Cloud 的日历回复专用域是 `hourmere.app`。自托管请使用自己的专用域，
先在测试实例验证，再在生产环境开启。Gmail 的回复实测可以记录，Apple 日历的回复会被忽略，
Outlook 尚未测试，请保留上面的人工处理流程。按上述步骤在测试实例配置收件域和可信认证来源，安装 Worker 依赖，
填写完整 HTTPS 入口地址，通过 Wrangler 密钥提示输入与服务器一致的签名密钥并部署。
地址或密钥缺失、格式错误时，Worker 会抛出临时错误，供发件方重试。若密钥格式正确但与
服务器不一致，服务器会返回 `401`，Worker 会丢弃邮件。
在 Email Routing 中将全收规则或启用子地址的 `rsvp` 规则指向转发 Worker，核对信封中的
`+token` 完整保留。全收规则也会接收无关邮件。采样时请改用独立的采样 Worker 和密钥，
并为私有 R2 桶设置 7 天自动删除规则。

## Public attribution

The application image built from this repository keeps a small “Powered by Hourmere” link
on public booking pages and a “Create your own booking link” link on booking confirmations,
including embedded pages. Self-hosted installations always show these links.
`HOSTED_SIGNUP_URL` configures their hosted service destination
and defaults to `https://hourmere.com`, independently of your instance's `PUBLIC_URL`. Set
the hosted sign-up page URL when available. The links send no booking details or tracking
parameters, and suppress the referrer.

Cloud hides the footer mark on booking pages and widgets only when the
[space that owns the page](/docs/branding) has Pro or Team with attribution removal.
The mark stays visible for Free and unassigned spaces and when the entitlement
cannot be read. There is no toggle. Signup and legal links, other pages and emails
stay unchanged.

中文：自托管、云端 Free 和未分配套餐的空间始终保留“由 Hourmere 提供支持”。
只有预约所属的云端 Pro 或 Team 空间获得移除署名权益后，预约页和嵌入页才会自动隐藏
页脚署名。读取失败时保留署名。没有手动开关，注册链接、法律链接、其他页面和邮件均不变。

## SMS reminders

An optional [operator-configured Twilio provider](/docs/sms-provider) sends booking
reminders to invitees who supply a mobile number and explicitly consent. Hosts enable
SMS per event type. Existing per-number, instance and organization limits apply; charges
belong to the operator's Twilio account. Signed inbound STOP messages suppress that
number across the instance, and START/UNSTOP re-enables it. SMS failures are isolated from
booking and email delivery. See the SMS guide for inbound webhook setup and limitations.

## Meeting poll credentials and recovery

The host dashboard, voter page and REST, MCP and CLI operations are available without a
meeting-poll feature switch. Public voter REST requests need no account. MCP and CLI require
their usual authentication in addition to the voter’s poll credential where applicable.

Set `PUBLIC_URL` to the public HTTPS origin that voters can reach. Configure `SMTP_URL`
and `MAIL_FROM`, run a `worker` or `all` process, and check delivery with a test invitation
before sharing a real poll. The poll worker skips messages without SMTP. It does not
write usable links to the development log mailer. See [email configuration](/docs/configuration#email-and-registration)
and [running workers separately](/docs/self-hosting#run-workers-separately).

Meeting polls use `BETTER_AUTH_SECRET` for mailbox/IP digests and encrypted mail credentials.
Back up this secret with the database and use the same value on every web and worker process.
Startup checks the stored key fingerprint before allowing the process to start; every public
poll operation also checks it. Changing this secret while voters or mailbox counters exist fails closed with
`meeting_poll_key_mismatch`. Never delete the fingerprint row to bypass this protection.
Replacing the instance secret also affects sessions, waitlists and mail accounting. See
the [configuration reference](/docs/configuration#server-and-database) before proceeding.

To recover, stop all application and worker processes and choose one procedure:

1. Restore the previous `BETTER_AUTH_SECRET` on every process, then restart. This preserves
   ballots, rosters, removal tombstones and mail budgets.
2. If the previous secret is lost or compromised, take a database backup and deliberately
   invalidate the affected polls using an operator database connection. In a transaction,
   delete from `meeting_polls` every row for which a `meeting_poll_voters` or
   `meeting_poll_mailbox_counters` row exists with that `poll_id`. Foreign-key cascades erase
   their voters, ballots, credentials and queued mail. This is irreversible without the backup;
   linked ordinary bookings remain. Set the replacement secret consistently and restart.
   With no voter or mailbox-counter rows left, startup records the replacement fingerprint.
   Polls without those rows remain. There is no dedicated invalidation CLI command.

Do not rotate live instances one process at a time. The shared request budget stores only
keyed digests with 60-second windows and expires old windows during requests. Reads allow
120 requests per minute; enrollment, recovery and verification share 10; voting, withdrawal
and reminder opt-out share 30. These public limits are per trusted client IP. Host creation,
invitation and resend separately share 10 per minute per organization and per known trusted
client IP. REST and MCP share these PostgreSQL counters across processes.
Keep proxy trust settings correct; IPv6 addresses within a /64 share one budget.

The hourly cleanup records deadline closure and removes expired unverified public sign-ups.
An hourly expiry job erases expired encrypted credentials. Digest-only voting credentials
can still authorize read-only access while the poll is retained. Mailbox counters for resends,
reminder opt-out and removals stay for the poll’s lifetime. There is no automatic terminal-poll
expiry in the current deployment. Delete the poll to remove its private data while keeping its
booking. Deleting the linked booking or organization also removes the poll. Minimal pseudonymous
replay records remain for 90 days after poll deletion and are then eligible for hourly cleanup.
Those records contain no poll or booking references. Organization deletion removes them immediately.

### 中文说明

管理端、投票网页及 REST、MCP、CLI 操作均可用，无需开启会议投票开关。投票人调用公开 REST 接口无需登录。MCP 和 CLI 仍需各自的常规认证，且相关操作须提供投票人自己的凭证。

将 `PUBLIC_URL` 设为投票人可访问的 HTTPS 地址，配置 `SMTP_URL` 和 `MAIL_FROM`，并运行 `worker` 或 `all` 进程。分享真实投票前，请先发送测试邀请并确认能收到邮件。未配置 SMTP 时，工作进程会跳过投票邮件，开发日志不会输出可用的投票链接。请参阅[邮件配置](/docs/configuration#email-and-registration)和[独立运行工作进程](/docs/self-hosting#run-workers-separately)。

所有网页和工作进程必须使用相同的 `BETTER_AUTH_SECRET`，并将其与数据库一起备份。此密钥用于生成投票相关摘要和加密邮件凭证。存在投票人或邮箱计数记录时，密钥不一致会阻止进程启动，公开投票操作也会拒绝请求。更换实例密钥还会影响会话、候补名单和邮件用量计数。请先查阅[配置参考](/docs/configuration#server-and-database)。

恢复时先停止所有应用和工作进程。恢复旧密钥可保留全部投票数据。若旧密钥丢失或泄露，请先备份数据库，再由运维人员在事务中删除所有含投票人或邮箱计数记录的投票，同时清除关联凭证、选票及待发邮件。普通预约及没有这两类记录的投票会保留。然后在所有进程上设置同一个新密钥并重启。请勿删除密钥指纹来绕过检查，也不要逐台在线更换。目前没有专用的 CLI 命令用来使受影响的投票失效。

按可信客户端 IP 计，每分钟最多读取 120 次，报名、找回和验证共用 10 次，投票、撤回和取消提醒共用 30 次。主持人创建、邀请和重发共用独立的限额，每个组织和每个已知的可信客户端 IP 每分钟各 10 次。REST 和 MCP 跨进程共用 PostgreSQL 计数。IPv6 地址按 `/64` 共用限额，请正确设置可信代理。

后台任务每小时记录到期关闭状态、移除已过期的未验证公开报名，并清除已过期凭证的密文。投票仍保留期间，可继续用只保留摘要的投票凭证读取允许查看的历史信息。重发、取消提醒及移除相关的邮箱计数随投票保留。已结束的投票没有自动删除期限。删除投票会清除其私密数据并保留预约。删除关联预约或所属空间也会删除投票。删除投票后，最少量的防重放记录会保留 90 天，之后由每小时清理任务移除。这类记录不再引用投票或预约。删除组织时，其防重放记录立即清除。
