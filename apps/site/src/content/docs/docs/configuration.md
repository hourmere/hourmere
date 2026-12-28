---
title: Configuration reference
description: Environment variables for the Hourmere server, workers and Docker Compose.
---

Server variables below come from
[`apps/server/src/config.ts`](https://github.com/hourmere/hourmere/blob/main/apps/server/src/config.ts).
Empty optional values usually mean unset; `AUTO_MIGRATE` must be omitted or explicitly
`true`/`false`. Direct processes read
their environment; Compose interpolates `.env` into the variables explicitly listed in
[`docker-compose.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.yml). Adding an arbitrary entry to `.env` does not pass it to a container.
Restart/recreate affected processes after changing configuration. The interactive
[`scripts/setup.sh`](https://github.com/hourmere/hourmere/blob/main/scripts/setup.sh) creates a private `.env` from [`.env.example`](https://github.com/hourmere/hourmere/blob/main/.env.example) and selects either the
plain Compose file or the optional automatic HTTPS override; see
[self-hosting](/docs/self-hosting) for the complete command sequence.

## Web build

| Variable | Default | Meaning |
|---|---|---|
| `VITE_PWA_ENABLED` | `true` | Build-time app installation and static offline shell. Empty or omitted uses the current default; only explicit `true` or `false` is otherwise accepted. Invalid values fail the build. `false` stops registration and emits a self-unregistering worker for existing clients. |

The web build reads this setting from the repository-root `.env` or its process environment.
Docker Compose forwards it from `.env` as a build argument; a direct Docker build needs
`--build-arg VITE_PWA_ENABLED=false`. Rebuild and redeploy after changes: setting a variable
on a running container cannot alter compiled files. Leave the example value empty to
follow future defaults. See [turn off app installation](/docs/self-hosting#turn-off-app-installation)
for commands and the delayed effect on clients that are offline.

All `VITE_*` values in the repository-root `.env` and `.env.*` files are public
client configuration: Vite exposes them to client code and referenced values end up in
the browser bundle. Never put secrets under a `VITE_` name.

Prebuilt image installs have no runtime PWA off switch. `VITE_PWA_ENABLED=false` plus
a restart cannot disable a PWA-enabled image. The image overlay also ignores `APP_IMAGE`
and disables source builds; use the [source-build conversion steps](/docs/self-hosting#turn-off-app-installation)
before deploying a replacement with PWA disabled.

## Server and database

PostgreSQL 18+ is required because migrations use `uuidv7()`. The bundled Compose stack
includes PostgreSQL 18.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | Required | PostgreSQL connection URL. Direct connections must preserve custom startup options; PgBouncer is unsupported. Compose fixes this to `postgres://hourmere@db:5432/hourmere`. |
| `DATABASE_CONNECTION_TIMEOUT` | `10` | Whole seconds, 1–3600, a request waits for a connection from the application pool or the sign-in pool before it fails; the two-connection lock pool that serializes team and invitation changes waits three times as long. The job queue's own pool (pg-boss, up to 5 connections) keeps its library defaults: pg-boss manages and retries its own polling and maintenance, and this setting does not change it. Such a request is answered `503 service_unavailable` with `Retry-After: 5`, and the server logs `database connection unavailable`. A safety limit, not a capacity setting: raising it only makes requests wait longer. See [Troubleshooting](/docs/troubleshooting#requests-fail-with-503-service_unavailable). |
| `PGPASSWORD` | Unset | PostgreSQL client password when absent from the URL. Compose sets it from `POSTGRES_PASSWORD`; do not percent-encode this separate value. |
| `PORT` | `3000` | Direct-server TCP port (`0`–`65535`). `0` lets the OS choose a port and requires an explicit `PUBLIC_URL`; links always use that configured external origin. In plain Compose, `.env` `PORT` changes the loopback host port; the container still listens on `3000`. The HTTPS override removes that host mapping, so `PORT` has no effect there. |
| `PUBLIC_URL` | `http://localhost:<PORT>` | External HTTP(S) origin, with no path/query. Hourmere must be served at the root of its own host name (no path prefix) in every deployment. Use HTTPS publicly. Plain Compose defaults to `http://localhost:3000` independently of its host port setting. Bundled Caddy requires an HTTPS hostname origin without a port. |
| `HOURMERE_DEPLOYMENT` | `self-hosted` | Leave unset, empty or `self-hosted` on your own instance. Only Hourmere Cloud uses `cloud`, which validates the Cloud profile at startup and assigns plans when spaces are created. Assigned spaces share a [request budget](/docs/api-conventions#organization-limits) across API keys and MCP OAuth consents. Billing remains inactive. |
| `CLOUD_DEFAULT_PLAN` | Unset | Required in Cloud. Choose `free`, `pro` or `team` for new personal and team spaces. Ignored on self-hosted instances. Existing spaces keep their current policy. |
| `HOSTED_SIGNUP_URL` | `https://hourmere.com` | Hosted service destination for public attribution and confirmation links. Set the hosted sign-up page URL when available; HTTP(S), no credentials, query or fragment. Independent of this instance’s `PUBLIC_URL`. Self-hosted installations always show attribution. |
| `PRIVACY_POLICY_URL` | Unset | This instance operator's privacy policy. Absolute HTTP(S) URL, at most 2048 characters, without credentials, whitespace or control characters. Empty hides the privacy link. |
| `TERMS_URL` | Unset | This instance operator's terms. Same URL rules as `PRIVACY_POLICY_URL`. Empty hides the terms link. |
| `BETTER_AUTH_SECRET` | Required | At least 32 non-whitespace random characters. Signs sessions, protects sign-in tokens and derives the recipient mail-accounting HMAC key. Changing it signs people out, resets recipient mail counters and clears all waitlist entries (including contact details and pending work); instance counts remain. Retained poll voters or mailbox counters block startup with a replacement secret. See [meeting poll backup and recovery](/docs/self-hosting#meeting-poll-credentials-and-recovery). |
| `AUTO_MIGRATE` | `true` | Apply SQL/job migrations on startup. `false` requires manual migrations first; startup still needs database access. Forwarded by the default Compose file with a default of `true`. |
| `WEB_DIST` | Unset | Built SPA directory. Not forwarded by the default Compose file: Docker sets `/app/apps/web/dist`; development uses Vite instead. |
| `EMBED_ALLOWED_ORIGINS` | Unset | Up to 32 comma-separated exact HTTPS website origins permitted to embed public booking pages. Empty disables embedding; no wildcards or paths. Loopback HTTP is accepted for local development. The app's own origin also requires an explicit entry. Assigned Cloud spaces must also approve each website. Their lists start empty. Other spaces expose the full list to signed-in accounts, including newly registered accounts when `SIGNUP=open`. Do not include hostnames you need to keep private. See [embed configuration visibility](/docs/embedding#copy-from-the-editor) for the endpoint and UI. |
| `CUSTOM_DOMAINS_ENABLED` | `false` | Enables booking hostname management, private TLS approval and routing for active names. Requires HTTPS `PUBLIC_URL` and a target on web and worker. Keep off in production. See the [isolated rehearsal](/docs/self-hosting#custom-booking-domains). |
| `CUSTOM_DOMAINS_RESOLVERS` | Unset | Two independent validating recursive DNS server IPs, comma-separated. Leave this and the ingress list empty to disable verification and private TLS approval. |
| `CUSTOM_DOMAINS_INGRESS_IPS` | Unset | Complete comma-separated list of public target addresses as seen by both resolvers. Use IPv4 A records only with bundled Caddy. |
| `CUSTOM_DOMAINS_ASK_ADDRESS` | Unset | Required on `web` and `all` with verification enabled. Bind the approval listener to one private or loopback IP. Not forwarded by the default Compose file. The custom-domain overlay reserves this IP for the app on ingress (default `172.30.62.3`). |
| `CUSTOM_DOMAINS_ASK_PORT` | `9081` | Private approval port. Must differ from the main listener port. Never publish it. Not forwarded by the default Compose file. The custom-domain overlay fixes it at `9081`. |
| `CUSTOM_DOMAINS_PROXY_IP` | Unset | Required on `web` and `all` with verification enabled. One exact private or loopback IP for both the trusted proxy peer and the TLS probe destination on port 443. Startup fails if `TRUSTED_PROXIES` does not trust this IP. Not forwarded by the default Compose file. The custom-domain overlay sets it from `PROXY_IP`. |
| `CUSTOM_DOMAINS_HELD_NAMES` | Unset | Comma-separated exact customer subdomains under abuse review, e.g. `meet.customer.org`. Keep identical on web, worker and offline cleanup. Restart all processes together. Holds stop approvals, serving, redirects and reuse before listeners open. Removal requires operator review and fresh proof. |
| `HANDSHAKE_SUBNET`, `HANDSHAKE_IP`, `HANDSHAKE_CADDY_IP` | `172.30.63.0/29`, `172.30.63.2`, `172.30.63.3` | Not forwarded by the default Compose file. Isolated TCP network, HAProxy source and Caddy destination. Change all three together to avoid overlap. Keep Caddy unpublished. |
| `CUSTOM_DOMAINS_TARGET` | Unset | Operator-controlled public ingress hostname distinct from the main hostname. Use a bare ASCII name without a trailing dot, scheme, port or path. |
| `CUSTOM_DOMAINS_RESERVED_ZONES` | Unset | Comma-separated public DNS zones under operator control, including admin domains. The main, ingress and configured mail domains are already reserved. Claims are excluded across each registrable domain. |
| `TEAM_PUBLIC_HOME_ORGANIZATION_IDS` | Unset | Up to 256 comma-separated organization UUIDs to enable [team home catalogues](/docs/team-public-home). Empty keeps every team home off. Surrounding whitespace and empty entries are ignored, including a trailing comma. Case is normalized. Invalid nonempty entries fail startup. Compose forwards this setting. |
| `ACCOUNT_DELETION_ENABLED` | `false` | Keep [account deletion](/docs/api-conventions#account-deletion) and [team deletion](/docs/api-conventions#team-deletion) off until account, team, purge and recovery UI acceptance is complete. This switch also controls the irreversible purge and deadline workers. For isolated testing, use `true` on both app and worker with working mail delivery. Recreate both services together. Turning this off stops recovery and purge without lifting suspensions or extending deadlines. |
| `DELETION_EXCLUSION_DIRECTORY` | Unset | Absolute path inside the container to a persistent, private directory outside database backups. Mount it on every worker and on the recovery container. A missing or insecure mount blocks claims. See [restore exclusions](/docs/self-hosting#replay-deletion-exclusions). |
| `TEAM_OWNERSHIP_TRANSFER_ENABLED` | `false` | Set `true` to enable the browser-only [team ownership transfer](/docs/api-conventions#team-ownership-transfer) in **Team members**. Set the same value on web and any separate worker so the worker can deliver verification emails. Recreate both services after a change. Unset or empty uses the default. Only `true` and `false` are valid nonempty values. The Compose worker inherits this setting from the app. |
| `ROUTING_FORMS_ENABLED` | `true` | Set `false` and restart the server to turn off [routing forms](/docs/routing-forms). Unset or empty uses the server default. Only `true` and `false` are accepted as nonempty values. Invalid values fail startup. Compose forwards this setting. With the default or explicit `true`, a legacy personal `route` handle keeps routing off and triggers a startup warning. |
| `RECURRING_BOOKINGS_ENABLED` | `false` | Controls admission of new [recurring bookings](/docs/recurring-bookings). Only `true` and `false` are accepted as nonempty values. Unset and empty values use the server default. Setup leaves it empty in `.env`; Compose forwards it to the app and its inherited worker. Turning it off preserves saved event rules, existing series, management access and scheduled delivery. |
| `TEAM_BOOKING_BULK_CANCELLATION_ENABLED` | `false` | Enable [bulk cancellation for team bookings](/docs#cancel-multiple-team-bookings) after operator acceptance. Set `true` on the app and on any separate worker, then recreate both services to apply the setting. Compose forwards it to both services. |
| `DEPARTURE_HANDOFFS_ENABLED` | `false` | Enable [departure booking handoff](/docs/booking-handoffs) after operator acceptance. Unset and empty values use the default. Startup rejects other nonempty values besides `true` and `false`. Set identically on web and worker and recreate them together. Compose forwards it to both services. |
| `WEBHOOKS_ENABLED` | `false` | Capture and deliver organization booking events for outbound HTTPS webhooks and Slack. No backfill; set identically on web and worker. See [booking webhooks](/docs/webhooks). |
| `WEBHOOK_ENCRYPTION_KEY` | Unset | Independent 32-byte base64 key required when webhooks are enabled or to configure [Slack notifications](/docs/slack). Encrypts signing secrets and Slack URLs; keep stable and backed up. Slack capture and delivery also require `WEBHOOKS_ENABLED=true`. |
| `WEBHOOK_PRIVATE_TARGETS` | Unset | Self-hosting only: up to 32 comma-separated exact `hostname:port`, `IPv4[/CIDR]:port[-port]` or `[IPv6[/CIDR]]:port[-port]` entries permitting private HTTP(S) webhook destinations. Empty preserves public HTTPS-only delivery. Set identically on web and worker. |
| `SSO_OIDC_ENABLED` | `true` | Unset, empty or `true` enables [organization OIDC single sign-on](/docs/sso). Set `false` to turn it off. Other values prevent startup. Set identically on web and worker. Turning it off preserves the team's stored SSO requirement. See [what off means](/docs/sso#what-off-means). |
| `SSO_SAML_ENABLED` | `true` | Unset, empty or `true` enables [organization SAML single sign-on](/docs/sso). Set `false` to turn it off. Other values prevent startup. Set identically on web and worker. Turning it off preserves the team's stored SSO requirement. See [what off means](/docs/sso#what-off-means). |
| `SSO_ENCRYPTION_KEY` | Unset | Independent canonical 32-byte base64 key that seals identity provider configuration, required before a team can save a provider. Keep it stable and back it up privately, separately from the database dump. The original key is required to read saved configuration. See the [SSO backup and recovery drill](/docs/self-hosting#sso-backup-and-recovery-drill). |
| `SSO_PRIVATE_TARGETS` | Unset | Used by server-side requests to providers for an enabled SSO protocol. Validated at startup in every state. Self-hosting only: up to 32 comma-separated exact `hostname:port`, `IPv4:port` or `[IPv6]:port` entries, one port each, for identity providers on a private network, or public ones on a port other than 443 listed by their public DNS name. HTTPS stays required. Separate from `WEBHOOK_PRIVATE_TARGETS`. See [private identity providers](#private-identity-providers). |
| `SCIM_PROVISIONING_ENABLED` | `true` (also unset or empty) | Set `true`, `1` or `on` to enable Users, Groups and discovery for team organizations, plus owner-only provisioning token creation and rotation. Set `false`, `0` or `off` to disable. An invalid value stops startup. Owners and admins can list and revoke tokens while disabled. See [SCIM provisioning](/docs/scim). |
| `MCP_OAUTH_ENABLED` | `false` | Enable MCP OAuth connectors alongside API keys. Requires HTTPS except on loopback; explicit organization approval and revocation at `/app/connected-apps`. No calendar/provider client credentials needed. Set identically on web and worker. |
| `HOURMERE_ROLE` | `all` | `all`: API and workers; `web`: API/queues only; `worker`: jobs and health endpoint only. The separate-worker Compose overlay fixes the app to `web` and the worker to `worker`, independently of this `.env` setting. |

Policy links belong to the instance's operator and are independent of `PUBLIC_URL` and
`HOSTED_SIGNUP_URL`. Self-hosted instances have no policy URL defaults: configure your own
legal pages before inviting users. Setup preserves the empty example values; Compose forwards
both variables to the app and its inherited worker. The app's public instance endpoint exposes
each configured URL so signed-out, signed-in, booking and MCP consent pages can link to it.

For the Hourmere hosted instance, set these values in its deployment environment and recreate
the app after deployment:

```dotenv
PRIVACY_POLICY_URL=https://hourmere.com/privacy
TERMS_URL=https://hourmere.com/terms
```

These values are explicit deployment settings; the server does not infer policies from a hostname.

`npm run dev` points the application at Vite (`http://localhost:5173`) and defaults signup to
open only when neither signup setting was supplied. Node 26 runs TypeScript sources
directly. The Docker image sets `NODE_ENV=production`; this is a runtime/library setting,
not a separate Hourmere mode switch. When MCP OAuth is enabled, registration, authorization
and token endpoint rate limits are explicitly enabled in every `NODE_ENV`, including when
it is unset. Their per-IP limits are 5, 30 and 20 requests per minute respectively; code
exchanges, refreshes and failed token requests share the token endpoint budget. Provider
429 responses carry `X-Retry-After` seconds; the authorization entrance limiter uses
`Retry-After`.

中文：自定义预约域名默认关闭。生产环境请保持关闭，仅供[隔离演练](/docs/self-hosting#custom-booking-domains)。
测试时主站须使用 HTTPS，在网页和后台进程中设置相同的 `CUSTOM_DOMAINS_ENABLED`、
`CUSTOM_DOMAINS_TARGET` 和 `CUSTOM_DOMAINS_RESERVED_ZONES`。入口主机名须与主站不同，
其他运维域名用逗号分隔。滥用审查期间将准确的子域名（如 `meet.customer.org`）写入
`CUSTOM_DOMAINS_HELD_NAMES`，多个域名用逗号分隔。Web、后台和离线清理须保持一致。
统一重启后，监听前即禁止该域名的签发、访问、跳转和复用，解除前须人工复核，解除后须重新验证。
主站、入口和已配置的邮件域名自动保留。
将两台独立的验证型递归 DNS 服务器地址填入 `CUSTOM_DOMAINS_RESOLVERS`，
将入口目标的全部公网地址填入 `CUSTOM_DOMAINS_INGRESS_IPS`，各项用逗号分隔。
两项均留空时不会验证域名或启动审批。自定义域名覆盖文件将 Web 进程的
`CUSTOM_DOMAINS_ASK_ADDRESS` 固定在入口网络上（默认 `172.30.62.3`），并用
`PROXY_IP` 设置唯一可信代理和探测目标 `CUSTOM_DOMAINS_PROXY_IP`。
启用验证后，若 `TRUSTED_PROXIES` 不信任这个地址，网页进程会拒绝启动。
`CUSTOM_DOMAINS_ASK_PORT` 在此模式下固定为 9081，禁止公开。

### Booking widgets and footer attribution

Self-hosted installations and Cloud spaces without a plan use `EMBED_ALLOWED_ORIGINS`
directly, even if a space has a saved list. They have no space editor. On upgrade,
[existing widgets keep their framing rules](/docs/self-hosting#upgrading-existing-booking-widgets).

For a Cloud space with a plan, the instance list is a ceiling. A verified owner or
admin replaces the [space’s list](/docs/embedding#allow-websites-for-a-cloud-space)
under **Booking embeds** in **Personal settings** or **Team settings**. An empty or missing
list blocks all embeds.
Each new embed request checks the booking owner’s list against current instance
and operator limits. Removing an origin takes effect as soon as the web process
loads the new configuration. Clearing the plan restores the instance list.
Saved entries can apply again after reassignment or when restrictions are lifted.
If Cloud cannot resolve the booking owner or read its policy, it refuses the embed.

Only Cloud Pro and Team spaces with the [attribution entitlement](/docs/branding)
automatically hide **Powered by Hourmere** on their booking pages and widgets.
Self-hosted installations and Free or unassigned spaces keep the mark. It also stays
visible if the operator disables removal or the decision is pending or unavailable.
Signup and legal links, other pages and mail are unaffected. `HOSTED_SIGNUP_URL`
changes the destination only.

中文：自托管实例和未分配套餐的云端空间直接使用 `EMBED_ALLOWED_ORIGINS`，
忽略空间列表，也没有空间级编辑入口。升级后原有嵌入规则不变。已分配套餐的云端空间
由已验证的所有者或管理员在**个人设置**或**团队设置**的**嵌入预约页面**中替换列表。未设置或留空均禁止嵌入。
每次请求都按预约所属空间的列表和当前运维限制检查，实例配置加载后立即生效。
清除套餐后恢复实例列表，重新分配套餐或解除限制后，保存的来源可能再次生效。
云端无法确定预约所属空间或读取其策略时，会拒绝嵌入。

只有获得移除署名权益的云端 Pro 和 Team 空间会在预约页和嵌入页自动隐藏页脚署名。
自托管、Free、未分配套餐、权益受限、加载中或读取失败时均保留署名。
`HOSTED_SIGNUP_URL` 只改变链接目标。注册链接、法律链接、其他页面和邮件不受权益影响。

### Private webhook receivers

**Hourmere Cloud MUST NEVER set `WEBHOOK_PRIVATE_TARGETS`.** With
`HOURMERE_DEPLOYMENT=cloud`, startup rejects nonempty `WEBHOOK_PRIVATE_TARGETS`,
`SSO_PRIVATE_TARGETS` or `CALDAV_PRIVATE_TARGETS`. `HOSTED_SIGNUP_URL` only controls
attribution links. A self-hosted process with a nonempty webhook allowlist prints a
startup warning without its values. This setting trusts
operators to choose the exact internal services an organization administrator may contact.

For example, `n8n:5678,192.168.1.0/24:8080,[fd12:3456::/64]:8443-8444` permits those exact
hosts/networks and ports. Hostnames use ASCII DNS labels, match case-insensitively and
allow one explicit decimal port; IPs and CIDRs may use an inclusive ascending port range.
Ports are 1–65535 without leading zeros. IPv6 entries require brackets around the address
and optional prefix. CIDRs must name their network base, without host bits. Wildcards,
missing ports, public IPs, unspecified addresses, link-local addresses and metadata endpoints
are rejected at startup, even when webhooks are disabled. Eligible addresses are RFC1918
IPv4, IPv4 loopback, IPv6 unique-local and IPv6 loopback. Always refused are the entire
`169.254.0.0/16` link-local range (including metadata at `169.254.169.254`), Alibaba metadata
at `100.100.100.200`, AWS's reserved service range `fd00:ec2::/32` (including metadata at
`fd00:ec2::254`), GCP metadata at `fd20:ce::254` and OCI metadata at
`fd00:c1::a9fe:a9fe`. CIDRs overlapping those ranges or containing those endpoints are
refused at startup; the same addresses are refused in DNS answers at delivery. IPv4-mapped
IPv6 (`::ffff:0:0/96`) and NAT64 prefixes `64:ff9b::/96` and `64:ff9b:1::/48` are ineligible too.

An allowed destination may use HTTP or HTTPS, a dotless hostname, an IP literal and a
nonstandard port. Matching uses the URL's effective port: omitted HTTP/HTTPS ports mean
80/443, which must still be explicit in the allowlist. Credentials and fragments remain
forbidden. Saving configuration does no DNS lookup or verification request, so acceptance
does not prove that a receiver exists or can be reached. At each delivery attempt all DNS
answers must fit one matching entry: hostname entries require every answer to be eligible
private/loopback space, while IP/CIDR entries require every answer inside that IP/network.
Mixed public/private answers and unions across entries are refused. An exact hostname entry
binds that host and port to private addresses, including after a DNS change; unrelated
ordinary public HTTPS URLs retain their public-only delivery path. The checked address is pinned to the socket;
redirects, proxies from environment variables and cookies remain disabled. HTTP requests
carry the same HMAC signature headers as HTTPS.

Organization administrators can choose any path on an allowed host and port. IP/CIDR
entries also permit every virtual host resolving entirely into the allowed range: the
administrator chooses the URL hostname and therefore the HTTP Host header, so an internal
reverse proxy routing by Host may expose multiple services. Delivery records include the
HTTP status (`httpStatus`, stored as `http_status`), revealing whether an allowed internal
destination responded. This visibility is inherent to allowing that destination.

Recreate web and worker together after changing the setting; pending attempts use the new
policy. See the [same-network n8n example](/docs/self-hosting#private-webhook-receivers)
and [booking webhooks](/docs/webhooks)
for configuration and delivery behavior.

### Private identity providers

`SSO_PRIVATE_TARGETS` serves outbound OIDC requests and SAML metadata imports by URL for
enabled protocols. The server validates it at startup even when both protocols are off.
It is empty by default. **Hourmere Cloud leaves it empty.** It is a separate operator setting and
never reuses `WEBHOOK_PRIVATE_TARGETS`; no team setting can add to it. It lists the identity
providers that the default rules cannot reach: those on a private network, and public ones
served on a port other than 443.

Each entry is one exact `hostname:port`, `IPv4:port` or `[IPv6]:port`, for example
`keycloak.internal:8443`. There are no CIDRs, wildcards or port ranges, and the port is
always explicit (`443` included). An IP entry must be RFC1918 IPv4, loopback or IPv6
unique-local space; link-local, metadata, IPv4-mapped and public addresses are refused at
startup, with the same rules as private webhook receivers. Only that exact host and port
match: a different port, or another hostname that resolves to the same address, does not.
When SSO uses an entry, the host's DNS answers are checked again on every request. They
must all be eligible private or loopback space. An entry whose hostname has public syntax,
a dotted name without a special-use suffix, may instead have them all public. That is how a
public identity provider on a non-default port, such as `idp.example.com:8443`, is reached;
list it by hostname, since public IP entries are refused. A single-label entry such as
`keycloak:8443` or `localhost:8443`, or one under `.local`, `.internal`, `.localhost`,
`.home.arpa`, `.service.arpa`, `.alt`, `.test`, `.example`, `.invalid` or `.onion`, accepts
only private or loopback answers. If a search domain or wildcard DNS expands such a name
to a public address, the request is refused before any connection. Answers that
mix the two, or include metadata, link-local or other reserved addresses, are refused, and
the checked address is pinned to the socket. A hostname that is not listed keeps the
default rules: public addresses only, on port 443 only.

These exact destinations still require HTTPS with a certificate for their hostname that
the server process trusts. `http://keycloak:8080` is refused even when listed. See the
[single sign-on guide](/docs/sso) for provider setup and recovery.

## Email and registration

| Variable | Default | Meaning |
|---|---|---|
| `SMTP_URL` | Unset | `smtps://user:password@host:465` or `smtp://…:587`; special credential characters must be percent-encoded. Remote SMTP requires TLS/STARTTLS. Without SMTP, emails go to logs. |
| `MAIL_FROM` | Unset | Required with SMTP, for example `Hourmere <bookings@example.com>`. Use a sender your SMTP provider accepts that can also receive calendar replies; see the requirements below. |
| `MAIL_WEBHOOK_SECRET` | Unset | 16–1024 printable ASCII characters without whitespace. Set on web and worker to enable `POST /api/mail/zeptomail/events` and suppression checks. After adding the webhook, enter the same value under **Authentication Key** in the Agent's **Webhooks** tab. Hourmere acknowledges unsigned callbacks without recording them. An empty value disables the endpoint and suppression checks. See [Zoho CPaaS email feedback](/docs/self-hosting#zoho-cpaas-email-feedback). |
| `MAIL_SUPPRESSION_ADMIN_TOKEN` | Unset | Separate instance operator bearer token for listing and removing suppressed addresses. Use 32–128 URL-safe characters (for example, the output of a separate `openssl rand -hex 32`). Set it on the web or combined process with `MAIL_WEBHOOK_SECRET`. See [manage suppressed email addresses](/docs/troubleshooting#manage-suppressed-email-addresses). |
| `CALENDAR_REPLIES_ENABLED` | `false` | Enable dedicated reply organizers for eligible new bookings, signed mail ingress, and RSVP display and notices for current hosts. Requires SMTP. Keep it off for live mail until the receiving path is ready and tested. |
| `CALENDAR_REPLY_DOMAIN` | Unset | Dedicated envelope recipient domain for calendar responses. Required when enabled. |
| `CALENDAR_REPLY_LOCAL_PART` | `rsvp` | Mailbox prefix before `+token`, up to 37 ASCII characters. The domain and prefix together must fit within 226 characters. |
| `CALENDAR_REPLY_INGRESS_SECRET` | Unset | Random adapter signing secret. Use 32–1024 printable ASCII characters without whitespace, such as the output of `openssl rand -hex 32`. Required when ingress is enabled. |
| `CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS` | Unset | Optional previous adapter signing secret during rotation. Use 32–1024 printable ASCII characters without whitespace and a value different from the current secret. |
| `CALENDAR_REPLY_TRUSTED_AUTHSERV_ID` | Unset | Identifier used by the trusted receiver in its Authentication-Results header. Required when ingress is enabled. |
| `CALENDAR_REPLY_MAX_BYTES` | `1048576` | Raw email request limit in bytes. Choose a positive whole number up to 1 MiB. |
| `CALENDAR_REPLY_MAX_PENDING_ROWS` | `2000` | Maximum pending replies across all replicas. Use a positive integer. |
| `CALENDAR_REPLY_MAX_PENDING_BYTES` | `134217728` | Maximum pending ciphertext bytes (128 MiB by default). Startup requires at least `4 * ceil(CALENDAR_REPLY_MAX_BYTES / 3) + 1024` bytes for one message including base64, envelope and encryption overhead (1,399,128 bytes at the default raw limit). |
| `CALENDAR_REPLY_RSVP_TRUE` | `false` | Reserved for future invitation delivery after real-client acceptance. |
| `BOOKING_MAX_INVITEE_RESCHEDULES` | `5` | Maximum invitee-initiated reschedules across one booking chain, including through old email links. `0` disables invitee rescheduling. Hosts may still reschedule; cancellation remains available. |
| `SLOT_SNIPPETS_ENABLED` | `false` | Enable the saved-event open-times picker and [agent snippet generation](/docs/open-time-snippets) through REST, MCP and CLI. Available in full to self-hosters. Enable only after public direct-slot booking pages are deployed on this same instance. Generation creates no reservation. |
| `FOLLOW_UP_HOST_NOTES_ENABLED` | `true` | Permit host-written follow-up notes. `false` rejects notification writes containing notes and omits notes from all outgoing follow-ups, including existing booking snapshots. Set identically on web and worker. Cloud startup requires an explicit `false`, even during the workflow email pilot. |
| `CLOUD_WORKFLOW_TEMPLATES_ENABLED` | `false` | Cloud only. Literal `true` allows approved Pro and Team spaces to edit and preview booker-only workflow email when workflows are enabled. Requires dedicated delivery configuration and positive limits. Keep off pending feedback acceptance. This switch cannot enable host notes. |
| `CLOUD_HOST_MAIL_POLICY_VERSION` | Unset | Cloud workflow mail policy version. The pilot requires `1`. |
| `CLOUD_HOST_MAIL_SMTP_URL` | Unset | Dedicated Cloud SMTP transport with separate credentials and no query options. |
| `CLOUD_HOST_MAIL_FROM` | Unset | Bare mailbox on a separate Cloud sending subdomain. |
| `CLOUD_HOST_MAIL_AGENT_ID` | Unset | Dedicated Cloud mail provider agent identifier. |
| `CLOUD_HOST_MAIL_WEBHOOK_SECRET` | Unset | Separate verification secret for signed feedback from the dedicated agent. Keep feedback configured after disabling the pilot. |
| `CLOUD_HOST_MAIL_PROBE_RECIPIENT` | Unset | Operator-controlled hard-bounce address that accepts plus aliases. Required for the pilot. See [sender checks and emergency stops](https://github.com/hourmere/hourmere/blob/main/docs/cloud-deployment.md#sender-feedback-and-emergency-stops). |
| `MAIL_RECIPIENT_MAX_PER_HOUR` | `5` | Maximum invitee/guest notification emails sent to the same trimmed, lowercased address in a rolling hour. Host emails are exempt. Also sets the separate app and SCIM invitation recipient caps. Positive integer. |
| `MAIL_RECIPIENT_MAX_PER_DAY` | `20` | Same per-recipient limits over a rolling 24 hours. Positive integer. |
| `INVITATION_GLOBAL_RECIPIENT_MULTIPLIER` | `4` | Multiplies the hourly and daily recipient limits to cap app and SCIM invitations to one address across the instance. Whole number from 1 to 2,147,483,647. |
| `SIGN_IN_MAIL_MAX_PER_HOUR` | `5` | Maximum sign-in emails sent to the same trimmed, lowercased address in a rolling hour, separate from booking recipient limits. Positive integer. |
| `SIGN_IN_MAIL_MAX_PER_DAY` | `20` | Same sign-in recipient limit over a rolling 24 hours. Positive integer. |
| `INVITATION_INVITER_MAX_PER_HOUR` | `20` | Maximum admitted app invitation creations and explicit resends per inviter in a rolling hour, across all their teams. Positive integer. |
| `INVITATION_INVITER_MAX_PER_DAY` | `100` | Same per-inviter admission limit over a rolling 24 hours. Positive integer. |
| `INVITATION_TEAM_MAX_PER_HOUR` | `50` | Maximum admitted app invitation creations and explicit resends per team in a rolling hour, across its inviters. Positive integer. [SCIM invitations](/docs/scim#invitations-and-initial-sync) use a separate organization budget. |
| `INVITATION_TEAM_MAX_PER_DAY` | `200` | Same per-team admission limit over a rolling 24 hours. Positive integer. |
| `MAIL_MAX_PER_HOUR` | `100` | Instance-wide booking notification/sign-in sends and team invitation attempt reservations in a rolling hour. `0` is unlimited. Invitee/guest/team invitation mail stops at this cap; host and sign-in mail may use up to 120% (rounded down), counting all these sends and reservations. |
| `WORKFLOWS_ENABLED` | `true` | Set `false` to pause booking workflows. Unset and empty values enable workflows, including on upgrades and on self-hosted instances without a paid plan. Startup rejects any nonempty value other than `true` or `false`. |
| `WORKFLOW_MAIL_MAX_PER_HOUR` | `20` | Instance-wide workflow email attempts in a rolling hour, only while workflows are enabled. A positive `MAIL_MAX_PER_HOUR` further limits this cap to 20% of the shared budget, rounded down. `0` suppresses all workflow email. |
| `WORKFLOW_OWNER_MAIL_MAX_PER_HOUR` | `5` | Workflow email attempts per personal owner or team in a rolling hour, only while workflows are enabled. `0` suppresses all workflow email. |
| `SIGNUP` | `first-user` | `first-user`, `closed` or `open`; this setting only controls registration. |
| `SIGNUP_ALLOWED_DOMAINS` | Unset | Comma-separated exact email domains, without `@` or wildcards. These domains may register even with `closed`. List subdomains separately. Invalid with `open`. |

Compose forwards the three workflow settings with empty defaults. Apply the same values to
every web process, worker and scheduler for the instance, and recreate the processes together
after changing them. Set `WORKFLOWS_ENABLED=false` to stop new capture and delivery admissions while
keeping authorized recovery operations available. See the
[booking workflow operating guide](https://github.com/hourmere/hourmere/blob/main/docs/workflows.md#operating-guide).

With `HOURMERE_DEPLOYMENT=cloud`, startup requires `FOLLOW_UP_HOST_NOTES_ENABLED=false`
even when custom workflow email is enabled. Self-hosted installations default to `true`.
Apply the same value to every `web`, `worker` and combined `all` process and recreate
them together. The bundled Compose worker inherits this setting from the app. Custom
deployments must pass it to both roles.
See [host-note operations](/docs/self-hosting#follow-up-host-notes).

These mail-volume limits default on, including when Compose passes empty variables. They accept whole
numbers up to 2147483647; negative or fractional values fail startup. Set them identically
on web and worker processes and recreate both after changing them. Set `MAIL_MAX_PER_HOUR`
below your SMTP provider's hourly allowance, allowing for the shared 20% host/sign-in
reserve and any other uses of the same SMTP account. Sign-in mail counts toward this cap
but can use the reserve so users can still sign in during a booking flood; its separate
recipient limits still apply. Suppressed notifications are terminal and are never sent
later, even after a limit resets. Suppressed sign-in jobs delete their outbox row without
sending, and every sign-in request retains the same HTTP response. See [email abuse controls](/docs/notifications#email-abuse-controls)
for retention and diagnostics.

Invitation admission uses the `MAIL_RECIPIENT_MAX_PER_HOUR` and
`MAIL_RECIPIENT_MAX_PER_DAY` defaults in its own recipient accounting domain. Admitted
requests do not consume the instance's `MAIL_MAX_PER_HOUR` sending allowance. The current
sender checks and debits ordinary, non-reserved shared capacity when it commits each
delivery attempt before SMTP. A failed or crashed attempt retains that reservation.
Team invitation delivery requires configured SMTP; the sensitive log transport never
prints the invitation body or usable link and never reports SMTP acceptance.

By default, `MAIL_FROM` is the organizer for new calendar invitations. Avoid a Gmail or Google Workspace
address, or any other address registered as a Google account: Gmail may treat it as a Google
organizer (unconfirmed). The mailbox must receive mail because calendar RSVP replies go to
it, independently of the email's Reply-To; a no-reply address that rejects mail bounces those
replies. `RSVP=FALSE` does not stop Gmail from sending Yes/No/Maybe replies there. Replies
to this mailbox do not automatically notify the host. A calendar decline never cancels
the booking. Use Cancel booking in Hourmere or the original email's
cancellation link. Keep the mailbox monitored and archive replies for manual host contact;
see the [calendar-reply runbook](/docs/self-hosting#handle-calendar-replies) for a fixed
single-host forwarding option and its multi-host limitation.

Cloud startup rejects enabling either calendar reply flag. On a self-hosted
instance with processing enabled, new eligible bookings use dedicated reply
addresses. Existing bookings keep their organizers. Disabling the setting stops assigning
new reply addresses. Existing reply organizers still need their receiving domain, valid SMTP
configuration and the same `BETTER_AUTH_SECRET` so updates and cancellations can reuse them. Rotating the auth secret also makes up to 24 hours of in-flight ingress spool rows unreadable.

Cloud 部署开启任一日历回复开关都会导致启动失败。在启用日历回复的自托管实例中，符合条件的新预约使用专用回复地址。
已有预约沿用其组织者地址。关闭此设置后，系统停止分配新的回复地址。为确保改期和取消继续使用原地址，请保留接收域名、有效的 SMTP 配置和原有的 `BETTER_AUTH_SECRET`。
更换该密钥也会导致过去 24 小时内仍在排队的回复无法解密。

Each web replica limits unverified failures to 120 per minute per IPv4 address or IPv6 /64.
At that limit, up to 20 further body reads are available per 60 seconds. Verified signatures
return a read immediately. Exhausting the allowance returns HTTP 429 before reading the body.
Expired messages no longer count toward either pending limit. New mail that would exceed
either limit gets HTTP 503 without consuming its delivery ID. Retry both 429 and 503.
Use the same settings on all web and worker replicas and restart them together.
Disabling and re-enabling invalidates queued replies. Before migration 0223, pause
forwarding and drain pending replies. Stop all old workers and web replicas before
starting the new version. Old receipts lack an enablement generation and
will be discarded without applying them.

中文：`CALENDAR_REPLY_MAX_PENDING_ROWS` 默认 2000 条，`CALENDAR_REPLY_MAX_PENDING_BYTES`
默认 134217728 字节（128 MiB），均为正整数。按密文大小计算，包含信封、Base64 和加密开销。
启动时字节上限不得低于 `4 * ceil(CALENDAR_REPLY_MAX_BYTES / 3) + 1024`，默认原文上限下为
1,399,128 字节。过期邮件不计入配额。超过任一上限时入口返回 HTTP 503，不占用新投递 ID。
每个 Web 副本按 IPv4 地址或 IPv6 /64 网段计数，每分钟未通过验证的失败达到 120 次后，
每 60 秒最多额外读取 20 次正文，验签成功立即归还一次额度。额度耗尽时，入口在读取正文前
返回 HTTP 429。收到 429 或 503 时，适配器都应重试。
所有应用和 worker 应使用相同配置并一起重启。
关闭后重新开启会使排队中的回复失效。升级至迁移 0223 前请暂停转发，处理完待处理的邮件。
停止所有旧版 worker 和 Web 副本后再启动新版本。旧记录没有启用代次，升级后不会生效。

For the [reference Email Worker](/docs/self-hosting#stage-a-cloudflare-email-worker),
Hourmere Cloud reserves `hourmere.app`. Self-hosters use their own dedicated
`CALENDAR_REPLY_DOMAIN`. Test the receiving path before setting `CALENDAR_REPLIES_ENABLED=true` in production. Configure
`MODE` and `HOURMERE_INGRESS_URL` on the Worker. The default `forward` mode needs the
current `CALENDAR_REPLY_INGRESS_SECRET` as a Worker secret. The separate `capture`
environment needs a private R2 binding (`CAPTURE_BUCKET`) with seven-day expiration and
a distinct Worker secret (`CAPTURE_KEY`, 32 random bytes in standard base64).

中文：Hourmere Cloud 使用 `hourmere.app` 专收日历回复，自托管请配置自己的专用域。
请先在测试实例验证收信链路，再在生产环境开启。按 [Worker 部署指南](/docs/self-hosting#stage-a-cloudflare-email-worker)
在转发 Worker 上配置完整的 HTTPS 地址和当前签名密钥。采样环境使用单独的加密密钥
和设有 7 天自动删除规则的私有 R2 桶。

For missing mail or spam placement, follow [email troubleshooting](/docs/troubleshooting#sign-in-emails-do-not-arrive-or-go-to-spam).

With `first-user`, the first person who signs in can register; after that the domain allowlist
applies. In either restricted mode, a pending, unexpired team invitation also permits its
exact email address to register only when the inviter's current email domain is in
`SIGNUP_ALLOWED_DOMAINS` or the inviter is the first user: the earliest remaining auth user
by creation time, with user id breaking ties. This check uses the current allowlist, including
for existing invitations. The inviter must also still belong to that invitation's team;
demotion while retaining membership does not remove signup eligibility. An invitation from
someone who left or was removed grants no registration exception or sign-in email to an
otherwise ineligible address. An invitee outside those domains cannot admit another address by
creating a team and inviting it; neither team creation nor invitation acceptance delegates
registration authority. With `closed` and no domains, only invitations from the first user
admit new accounts, so an empty instance must first be bootstrapped in `first-user` mode or
by an administrator. Invitees must still prove ownership of the email address and accept the
invitation separately to join the team. Canceled, expired and accepted invitations grant no
registration exception. New addresses that are not allowed get the same sign-in response,
but no email.

## Proxy, security headers and timeouts

| Variable | Default | Meaning |
|---|---|---|
| `TRUSTED_PROXIES` | Unset | Comma-separated proxy IPs/CIDRs trusted to send `X-Forwarded-For`. Use addresses as seen by the app. The Caddy override sets this to the exact `PROXY_IP` regardless of this variable's `.env` value; do not trust the entire Docker/private subnet. |
| `HSTS_MAX_AGE` | `31536000` | Whole non-negative seconds. Sent only for HTTPS `PUBLIC_URL` outside localhost; `0` asks browsers to forget the policy. Configure subdomains/preload at the proxy if desired. |
| `HTTP_HEADERS_TIMEOUT` | `20` | Whole seconds, 1–3600, to receive request headers. Must not exceed request timeout. |
| `HTTP_REQUEST_TIMEOUT` | `60` | Whole seconds, 1–3600, to receive the request. |
| `BOOKING_EXPORT_MAX_CONCURRENT` | `2` | Process-wide CSV export cap, 1–8; empty means unset; invalid values prevent startup. The export service refuses excess requests with `409 export_busy` before acquiring a connection. Keep pool headroom for other requests. Streams close after 30 seconds without reader progress and after five minutes overall. See [CSV exports](/docs/booking-export). |
| `AUDIT_LOG_RETENTION_DAYS` | `forever` | How long teams and personal spaces that keep the default retain their [audit log](/docs/audit-log#retention): `forever` or a whole number of days from 30 to 3650; invalid values prevent startup. Owners may choose their own. The worker deletes older events hourly and never anything younger than 30 days. |
| `HTTP_KEEP_ALIVE_TIMEOUT` | `125` | Whole seconds, 1–3600, for an idle HTTP connection. Keep above the proxy's upstream idle timeout. |

## Social sign-in

Set both ID and secret for a provider, or neither. These authorize signing in, separately
from connecting a calendar.

| Variable | Default | Meaning |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Unset | Google sign-in client; callback `{PUBLIC_URL}/api/auth/callback/google`. |
| `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` | Unset | Microsoft sign-in client; callback `{PUBLIC_URL}/api/auth/callback/microsoft`. |

### Sign in with Google

1. Create or select your own project in [Google Cloud Console](https://console.cloud.google.com/).
   Open **Google Auth Platform**, configure **Branding** with your app name, support email
   and contact details, then choose the **Audience** appropriate for your users. Use
   **External** if accounts outside your Google Workspace organization need access.
2. In **Data Access**, configure only the basic identity scopes `openid`, `email` and
   `profile` for sign-in (Google may show the equivalent `userinfo.email` and
   `userinfo.profile` names). Calendar access uses the separate client below.
3. In **Clients**, choose **Create client → Web application**. Add the exact authorized
   redirect URI `<PUBLIC_URL>/api/auth/callback/google`, replacing `<PUBLIC_URL>` with your
   configured origin, for example
   `https://hourmere.example.com/api/auth/callback/google`. For `npm run dev`, use
   `http://localhost:5173/api/auth/callback/google`. The scheme, hostname, path and trailing
   slash must match exactly; do not add a slash after `google`. JavaScript origins are
   unnecessary for this server-side flow. See Google's
   [OAuth client setup](https://developers.google.com/identity/protocols/oauth2/web-server#creatingcred).
4. Copy the client ID and secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in your
   private `.env`. Keep `PUBLIC_URL` set to the same external origin. Never commit the
   credentials. The default Compose file forwards both variables; recreate affected
   services with `./scripts/compose-up.sh -d --wait`, or restart direct server processes.
5. Open your instance's `/sign-in`, choose **Continue with Google** and confirm that Google
   returns you to Hourmere. The instance's registration policy still applies to new users.

Google sign-in requests only `openid`, `email` and `profile`, with no offline access or
Google refresh token. An **External** app in **Testing** that requests only these basic
identity scopes allows any Google account to sign in without being on the test-user list,
subject to Google Workspace administrator controls. See Google's
[OAuth app state overview](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview).
Google's Testing refresh-token expiration rule exempts these basic identity scopes; it
affects the separate calendar grant described below.

Sign-in and calendar OAuth clients in the same Google Cloud project share one publishing
status and test-user list. Separate client credentials do not give them separate publishing
settings; calendar access still requires test users while the project is in Testing.

### Sign in with Microsoft

Microsoft sign-in requires an email claim the auth library treats as verified. In Entra Token
configuration add optional ID token claims `verified_primary_email` and
`verified_secondary_email`; without verified email, the user gets `EMAIL_NOT_VERIFIED` and
must use an email link.
The sign-in button reads **Sign in with Microsoft**.

Microsoft sign-in requests only `openid`, `profile` and `email`. It establishes an Hourmere
session; subsequent requests and session renewal use that session without refreshing the
Microsoft access token. No sign-in feature consumes that token after authentication, and
the unused Better Auth token retrieval/refresh endpoints are disabled. Sign-in therefore
does not request `offline_access` or need a Microsoft refresh token. Microsoft requires
[`offline_access` to issue refresh tokens](https://learn.microsoft.com/en-us/entra/identity-platform/scopes-oidc#the-offline_access-scope).
The separate [Microsoft Calendar connection](/docs/microsoft-calendar) requests it with
`Calendars.ReadWrite`, uses the `MICROSOFT_CALENDAR_*` client credentials and stores its own
encrypted tokens; Microsoft sign-in credentials never authorize calendar access.

## Google Calendar

These three settings are a separate client/key from social sign-in. Configure all three
together or leave them unset. See [Google Calendar](/docs/google-calendar).

| Variable | Default | Meaning |
|---|---|---|
| `GOOGLE_CALENDAR_CLIENT_ID` | Unset | Web client for `{PUBLIC_URL}/api/calendar/google/callback`. |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | Unset | Matching OAuth client secret. |
| `MICROSOFT_CALENDAR_CLIENT_ID` | Unset | Separate Entra Web client for `{PUBLIC_URL}/api/calendar/microsoft/callback`; supports organizational and personal accounts. |
| `MICROSOFT_CALENDAR_CLIENT_SECRET` | Unset | Matching Entra secret value. Requests delegated `Calendars.ReadWrite` with identity and offline access for calendar discovery, busy-time conflict checks and booking writeback. |
| `CALENDAR_ENCRYPTION_KEY` | Unset | Exactly 32 random bytes in base64 (`openssl rand -base64 32`), independent of authentication and webhook keys. Startup rejects reused keys. Back up securely; losing/changing it makes saved tokens unreadable. |

Each OAuth calendar provider requires its client ID, secret and `CALENDAR_ENCRYPTION_KEY` together. Calendar
connections require HTTPS except on loopback development hosts. Disabled configuration
keeps local connections visible so people can disconnect or stop using their calendars.

For an External Google app in **Testing**, non-basic calendar refresh tokens expire after
**7 days**, causing weekly disconnections; see Google's official
[expiration rules](https://developers.google.com/identity/protocols/oauth2#expiration).
Set publishing status to **In production** for ongoing use. External unverified apps
requesting sensitive or restricted scopes still have an **unverified app warning screen**
and **100-user cap**, as explained in Google's
[app state overview](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview).
The self-hoster is responsible for any required
[sensitive-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)
for their project. Each Google Cloud project is verified separately; a self-hosted instance
uses your own project. See
[Google Calendar publishing requirements](/docs/google-calendar#publishing-status-and-verification)
for recovery and exceptions.

## CalDAV

`CALENDAR_ENCRYPTION_KEY` enables [CalDAV connections](/docs/caldav); no OAuth client or
hosted-service entitlement is needed. Use the same existing calendar key if other
calendar accounts are already connected. Run workers with the same key and outbound
settings as the web process.

| Variable | Default | Meaning |
|---|---|---|
| `CALDAV_PRIVATE_TARGETS` | Unset | Operator-only private host/port or CIDR/port exceptions for generic CalDAV connections, using the same syntax as `WEBHOOK_PRIVATE_TARGETS`. This is a separate CalDAV allowlist. |
| `CALDAV_ALLOWED_ORIGINS` | Unset | At most 32 comma-separated exact HTTPS origins allowed to receive Basic credentials for generic CalDAV connections, in addition to the submitted server origin. Wildcards, userinfo, paths, queries and fragments are refused. |

Public destinations follow the [CalDAV hostname policy](/docs/caldav#known-limitations)
and require HTTPS on port 443. Private exceptions keep TLS verification and block
link-local and cloud metadata targets.
An allowed private address does not authorize credentials to cross origins; an allowed
origin does not bypass address checks. Both policies apply to discovery, sync and writes.
The iCloud preset at `https://caldav.icloud.com/` uses its own public-only policy.
Discovery can authorize and save one exact `p<1–3 digits>-caldav.icloud.com` shard
over HTTPS port 443. Real iCloud acceptance is pending.
Private Nextcloud servers need a narrow exception and a certificate trusted by the process.

## Compose-only settings and overrides

These settings control Docker Compose rather than the server configuration loader. Compose
2.24.4 or newer is required for the HTTPS and worker overlays' `!reset` tags. Setup defaults to the
HTTPS path and writes the combined `COMPOSE_FILE`; copying [`.env.example`](https://github.com/hourmere/hourmere/blob/main/.env.example) without setup
keeps the plain path.

| Variable | Default | Meaning |
|---|---|---|
| `POSTGRES_PASSWORD` | Required | Initializes the PostgreSQL role and becomes the app's `PGPASSWORD`. Changing `.env` does not change an already initialized database role's password. |
| `COMPOSE_FILE` | [`docker-compose.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.yml) | Not forwarded by the default Compose file: consumed by the Compose CLI. Setup writes `docker-compose.yml:docker-compose.proxy.yml` for bundled HTTPS, or [`docker-compose.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.yml) for plain mode. After setup, run [`./scripts/enable-worker.sh`](https://github.com/hourmere/hourmere/blob/main/scripts/enable-worker.sh) to select the separate-worker overlay safely; it preserves the proxy selection and automatically switches the app to `web`. The saved `.env` preserves this choice for backups and upgrades without editing tracked Compose files. |
| `COMPOSE_PROJECT_NAME` | `hourmere` | Not forwarded by the default Compose file: consumed by the Compose CLI to select containers, networks and volumes. Setup persists this name; set it in setup's environment to choose an independent deployment. Keep the original name when migrating an existing installation; persist the new name when restoring to a separate project. |
| `APP_IMAGE` | `hourmere:local` | Local image tag built from this checkout; `pull_policy: never` remains in force. Use a distinct tag for independent deployments on one Docker host. No prebuilt public image is published yet. |
| `PROXY_SUBNET` | `172.30.62.0/28` | Not forwarded by the default Compose file: the HTTPS override uses this dedicated IPv4 ingress subnet. Change it together with `PROXY_IP` and `PROXY_DYNAMIC_RANGE` before starting if it overlaps another network or another deployment. |
| `PROXY_IP` | `172.30.62.2` | Not forwarded by the default Compose file: the HTTPS override assigns Caddy this address and forwards it as the app's `TRUSTED_PROXIES`. Must be a free usable address in `PROXY_SUBNET`, outside `PROXY_DYNAMIC_RANGE`. |
| `PROXY_DYNAMIC_RANGE` | `172.30.62.8/29` | Not forwarded by the default Compose file: the HTTPS override allocates app and one-off app container addresses from this range inside `PROXY_SUBNET`, keeping Caddy's `PROXY_IP` outside it. Workers use only the default network. Change all three network settings together for another subnet/deployment. |

Enable a separate worker from the deployment checkout, then verify that Compose selects it
before recreating the stack. For plain mode, remove both lines of the proxy verification
(the `grep -qx proxy` line and its following failure-message line) before pasting:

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

The helper rewrites only `COMPOSE_FILE` in `.env`,
handles quoted/unquoted and `export COMPOSE_FILE=` assignments, keeps mode `600` and
refuses symlinks. Run [`./scripts/disable-worker.sh`](https://github.com/hourmere/hourmere/blob/main/scripts/disable-worker.sh) to deselect it, after removing the
worker container as described in [self-hosting](/docs/self-hosting#switch-back-to-a-single-container).
If editing manually, replace the whole quoted line, for example:

```dotenv
COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml:docker-compose.worker.yml'
```

Keep custom overlays inside the quotes. A shell-exported `COMPOSE_FILE` overrides `.env`;
the block unsets it only inside its subshell. Unset it separately before standalone
helper or Compose commands so they read `.env` too.

The helper refuses a leading UTF-8 BOM, YAML-style `COMPOSE_FILE: ...`, duplicate settings
and unsupported syntax without changing the file. Save `.env` as UTF-8 without BOM and use
one complete `COMPOSE_FILE='...'` assignment. If old instructions produced
`COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml':docker-compose.worker.yml`,
move the worker suffix inside the closing quote, as in the complete example above; retain
every existing overlay. Existing line endings, including CRLF, are preserved.

Plain mode publishes `127.0.0.1:<PORT>:3000` for your own host proxy or a private local
trial. The HTTPS override removes all app host mappings, publishes TCP 80/443 and UDP 443 on
`proxy`, and keeps PostgreSQL unpublished. Caddy preserves Host and sets forwarded
client/protocol headers; `PUBLIC_URL` must remain the exact external HTTPS origin for
origin checks, redirects and Secure cookies. Its `caddy-data` and `caddy-config` volumes
persist certificates and state across recreations. Keep them in the backup/recovery plan.
Publish only DNS A with the IPv4-only bundled ingress network; see the self-hosting guide
before enabling IPv6/AAAA. Proxy setup requires SMTP for sign-in; private log-mailer tests
are described there too. Setup omits the development `DATABASE_URL` from the generated `.env`.

To disable automatic migrations, set `AUTO_MIGRATE=false` in `.env`; the default Compose
file forwards it to the app and the worker overlay inherits it. The overlay inherits the
base app's configuration, so custom app-only overrides do not also configure the worker.
For example, to disable automatic migrations in a custom override when using a worker,
set both services explicitly:

```yaml
# compose.override.yaml
services:
  app:
    environment:
      AUTO_MIGRATE: 'false'
    stop_grace_period: 35s
  worker:
    environment:
      AUTO_MIGRATE: 'false'
    stop_grace_period: 35s
```

Before disabling automatic migrations, run both migration sets using the same image/config,
for example `docker compose run --rm --no-deps app npm run db:migrate` while PostgreSQL is
already running and application traffic/workers are stopped. Keep the database, signing
secret and calendar key consistent across all roles. Never commit a rendered Compose config
containing secrets.

## Queued sign-in emails

All sign-in link requests use the same durable queue path, including addresses that cannot
register. Workers check the current registration policy, invitations and existing accounts
before delivery. `HOURMERE_ROLE=web` therefore requires a separate worker for sign-in email.
The five-minute token lifetime starts when the link is requested, not when a worker sends
it; expired or consumed links are discarded.

Jobs store only an outbox ID. The outbox encrypts the recipient and fragment URL with a
purpose-specific key derived from `BETTER_AUTH_SECRET`, and binds the ciphertext to its row
and `PUBLIC_URL` origin. Delivery removes the row; a worker cleans expired rows every minute.
Changing the secret or public origin makes pending mail unreadable, so request new links
after such a change. An SMTP acceptance followed by a lost database commit can produce a
duplicate copy of the same one-time link. Configure SMTP before inviting others: the log
mailer still prints delivered links, and anyone reading them can sign in.

## Independent Zoom account connections

| Variable | Default | Purpose |
| --- | --- | --- |
| `ZOOM_CLIENT_ID` | Unset | Confidential user OAuth client; identity scope `user:read:user`, S256 PKCE, fixed `{PUBLIC_URL}/api/conference/zoom/callback`. |
| `ZOOM_CLIENT_SECRET` | Unset | Matching confidential client secret; never expose it to the browser. |
| `CONFERENCE_ENCRYPTION_KEY` | Unset | Independent canonical 32-byte base64 key for conference credentials and OAuth verifiers. Keep stable and back up privately. |
| `ZOOM_MEETINGS_ENABLED` | `false` | Explicit meeting authorization and automatic Zoom for personal/individual single-host events; requires all three settings above. |
| `ZOOM_WEBHOOK_SECRET_TOKEN` | Unset | Secret Token from the Zoom app's webhook configuration; independently enables signed `POST {PUBLIC_URL}/api/conference/zoom/events` for endpoint validation and app deauthorization. Empty leaves this endpoint at 404; a configured token must have at least 16 characters. Configured `ZOOM_CLIENT_ID` must match the signed deauthorization payload or the event is ignored, including old-app events after switching apps. Use the same URL for Event Subscriptions and the Deauthorization Notification Endpoint URL; see [automatic Zoom](/docs/automatic-zoom). Forwarded by Compose with an empty default. |

The OAuth client ID, client secret and encryption key are required together when either Zoom client field is configured. A key alone
does not enable Zoom. These settings do not enable sign-in, calendar access or meeting
creation by themselves. Automatic creation also requires the flag, explicit meeting permissions
and the actual host's session or own API-key account selection on each opted-in event. Existing passive
Zoom labels remain inert. Collective/round-robin automatic Zoom is unsupported. Existing
committed meeting intents reconcile after disabling the flag. See [Zoom account connections](/docs/zoom-connections) for the conservative
returned-scope policy, actual-client prerequisites and local-disconnect semantics.

Before inviting real Zoom users, configure the app's public HTTPS event endpoint and matching
Secret Token. This secret is separate from `ZOOM_CLIENT_SECRET` and does not require
`ZOOM_MEETINGS_ENABLED` or OAuth configuration to remain enabled: keep receiving removals
after disabling new connections. Zoom sends production app deauthorization notifications
for public apps; its private/development apps do not trigger those notifications.

## Automatic Google Meet

`GOOGLE_MEET_ENABLED` defaults to `false`. With Google Calendar write configuration it allows explicit individual, collective and round-robin automatic Meet event types. Collective meetings require an explicitly selected eligible organizer; round robin uses its assigned eligible host. Other collective hosts do not need a Google account. Existing committed intents continue reconciling after disabling the flag; no old provider labels are activated. See [automatic Google Meet](/docs/automatic-google-meet) for pending/failure and notification semantics.

## Paid-booking foundation

`PAID_BOOKINGS_ENABLED` defaults to `false`. Set it to `true` with a complete Stripe
test-mode configuration to accept paid bookings through Stripe Checkout and receive signed
events at `POST /api/webhooks/stripe` in an isolated instance. Live checkout stays disabled. Holds expire
regardless of this setting. Retained refunds for a configured Stripe account and mode
also continue to run. Compose forwards the optional Stripe settings unset by default.
When using a `_FILE` setting, supply the path inside the container and mount the secret file
read-only for each server role.
See [the operator note and limitations](/docs/payments).

## SMS reminders

See [SMS reminders and opt-out](/docs/sms-provider) for operator-owned Twilio credentials,
signed inbound webhook setup, SMS-specific secret files, durable limits and retention.
SMS is off without `SMS_PROVIDER`. When configured, hosts can enable reminders per event
type for invitees who give a mobile number and consent. Hourly metadata cleanup continues
when SMS is disabled. All SMS charges belong to the operator's Twilio account.
