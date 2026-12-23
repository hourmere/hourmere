# Custom domains for booking pages

[Connect a custom booking domain](https://hourmere.com/docs/custom-domain-setup) ·
[连接自定义预约域名](https://hourmere.com/docs/custom-domain-setup#简体中文) ·
[Operator guide / 运维指南](https://hourmere.com/docs/self-hosting#custom-booking-domains)

**Management, verification, TLS admission, host routing, custom-domain booking
services and the browser flow are off by default.** Custom domains are not yet
available in Cloud v1. The [plan decision](entitlements.md#which-organization-applies)
allows one custom hostname per organization on Pro and Team once enabled.
Rehearse on an isolated deployment and obtain explicit operator approval
before rollout. A successful drill does not enable any domains.
Code references use `9b186d639`. In references, `S/` means `apps/server/src/`,
`W/` means `apps/web/src/` and `P/` means `packages/`.

## What the invitee sees

A team connects `meet.example.org` and shares
`https://meet.example.org/team/Acme/demo`. The invitee chooses a time, books and
sees confirmation at that address. The main URL
`https://hourmere.app/team/Acme/demo` keeps working throughout. Use the same
paths on both hosts so switching back requires no slug migration or redirect chain.

| Surface | Decision |
| --- | --- |
| Reusable events | Serve only `GET`/`HEAD /:handle/:slug` and `/team/:teamSlug/:slug` on the custom host. Preserve exact team slug case. Include hidden events by direct link and the normal group, series and waitlist options when eligible. No apex, wildcard, path prefix, root landing page, directory or short aliases. |
| Booking UI | Serve a minimal full-window HTML page with the booking form in a dedicated cross-origin frame on `PUBLIC_URL` (the **main origin**). Give the frame an accessible title, responsive layout, keyboard access and a visible “Open on Hourmere” main link for blocked frames. Keep customer scripts, analytics and custom HTML out. |
| Inline and popup embeds | Offer the branded full-page URL from the widget. Serve the script, translations and actual `/embed/…` frame on main even for branded events. No customer-hosted widget code or nested widget frames. A saved snippet must remain safe after the customer sells the domain. |
| Main only | Sign-in, invitations, admin, all API routes (including public reads and writes), MCP, OAuth, SSO, discovery, webhooks, PWA, profiles, team home, polls, routing, one-time links, handoffs, waitlist verification/offers, manage, cancel, reschedule and checkout. No SPA fallback on custom hosts. For a payable event on self-hosted, use main from the outset and redirect an incoming valid alias there before collecting input. |

These boundaries follow `W/App.tsx:103-112,157-183,217-221` and
`P/core/src/embed.ts:31-56`. A second copy of the full SPA would use the current
origin for its API client and private links (`W/api/client.ts:54-64`,
`W/public/AddToCalendar.tsx:71`, `W/public/BookingSeries.tsx:351-356`,
`W/public/BookingPage.tsx:1393-1399`). Keeping the form on main also preserves
the one-time display of a manage link on installations without mail. Checkout
holds origin-local state and has a configured return origin
(`W/public/BookingPage.tsx:804-822`, `S/server.ts:1011-1019`).

## Who can connect a name

Use one explicit serving decision for management admission, DNS workers, TLS,
routing and link generation. Resolve the **persisted resource owner's** organization.
A session's active space matters only for management. A valid certificate, DNS
answer or plan name alone grants no access.

* **Cloud** requires an enabled instance, a live organization, an assigned Pro or
  Team plan and effective `domain.custom === true` after restrictions. Free,
  unassigned, cleared and explicitly restricted spaces cannot activate. Continue
  enforcing seat and event admission separately. Preserve all Cloud hard stops
  (`docs/cloud-deployment.md:11-26,30-34`).
* **Self-hosted** defaults off. An operator may opt in with the same DNS, edge,
  proof and isolation rules, without a plan or billing check. Keep attribution.
  Require an HTTPS main origin, a distinct operator-controlled ingress target,
  a private TLS approval listener and working verification workers. The settings
  `CUSTOM_DOMAINS_ENABLED` and `CUSTOM_DOMAINS_TARGET` must agree across web and
  workers. A kill switch takes precedence over stored state.
* `S/custom-domain-policy.ts` resolves the live owner's grant under the
  configured ceiling. Only self-hosted can grant the feature without a plan.
  Generic admission alone cannot distinguish the two null-plan cases.
  Unknown policy or database failure denies issuance and custom traffic, leaves
  management status “temporarily unavailable” and selects main for new links.
  Never persist a downgrade on a failed read.

Use main-origin, verified owner/admin browser sessions only (personal owner for a
personal space). Require current membership, live SSO where enforced, matching
path and active organization, exact write Origin, `X-Expected-Organization-Id`
and expected revision under the organization lock. Reject API keys and OAuth.
Follow `S/organization-embed.ts:106-149` and `CONTRIBUTING.md:537-570`.

### Management API

Keep `CUSTOM_DOMAINS_ENABLED=false` in production. For isolated testing, set it
to `true` with an HTTPS `PUBLIC_URL` and a distinct bare `CUSTOM_DOMAINS_TARGET`.
List additional operator zones such as admin domains in the comma-separated
`CUSTOM_DOMAINS_RESERVED_ZONES`. The main, target and configured mail domains
are reserved automatically. The switch enables management, private TLS approval
and booking pages for active bindings. TLS requires both the [verification worker
configuration](#verification-worker-configuration) and [private listener
settings](#private-tls-service-in-the-web-process). The proposed manual
`POST …/verify` remains pending.
Keep production traffic on main until all release prerequisites are met.

`GET /api/v1/instance` exposes only the common `customDomainsEnabled` flag for this
feature. Check the current organization's `features["domain.custom"]` in
[entitlement discovery](api-conventions.md#organization-entitlements). Missing
values mean unknown. All operations below use private, no-store responses on
`/api/v1/organizations/{organizationId}/booking-domain` and return 404 when off.

| Operation | Contract |
| --- | --- |
| `GET` | Returns `{allowed, domain}`. An empty slot has `domain: null`. An existing claim includes ID, revision, canonical name, TXT owner, CNAME target, stored state, last outcome, next check and deadlines. Status never returns a proof or digest. |
| `POST …/challenges` | Send JSON `{"name":"meet.customer.org","expectedRevision":0}` for a new claim. To rotate, send the current claim's `id` and its numeric `expectedRevision` instead. Save `txtValue` from the response alongside the updated `domain`. A pending proof is replaced immediately. For a held name the new proof is staged. |
| `DELETE ?id={claimId}&expectedRevision={revision}` | Discards a pending claim or retires a held name and frees the slot. Returns 204. |

The expected organization header is optional for status and required for both
writes. A space can obtain five challenges per 24-hour window, including rotations.
Disconnecting does not reset the window. On 429 wait before requesting another
proof. On 409 refresh status before deciding whether to retry. A conflict
identifies no other tenant. Loss of grant blocks new proofs with 403
`entitlement_denied` and leaves inspection and disconnect available. Unknown
policy returns 503 for status and challenges. Explicit disconnect needs no plan
lookup. [Audit entries](audit-log.md#stable-actions-and-detail-allow-lists)
record actor, organization, transition, generation and reason atomically,
without proofs or request contents. Treat simultaneous browser tabs as competing
writers. Keep these operations in OpenAPI with session-only parity exemptions.

自定义预约域名管理默认关闭，生产环境请保持关闭。仅主站已验证的个人空间所有者或团队所有者、
管理员可以操作，需要满足当前团队的单点登录要求。每个空间限一个域名。云端须有未受限制的
Pro 或 Team 权益，自托管启用后无需套餐并保留署名。写入须带主站 Origin 和
`X-Expected-Organization-Id`。首次申请传修订号 0，轮换或断开时传当前申请 ID 与修订号。
TXT 值只返回一次，遗失后请轮换。每个空间每 24 小时限申请 5 次（含轮换），断开不会重置额度。
遇到 409 请先刷新，503 表示暂时无法确认状态。
失去权益后仍可查看和断开。Web 进程还需配置私有 TLS 审批监听器和代理 IP。
未配置 DNS 验证时不会启动 TLS 审批。只有已激活的域名可参与路由，生产环境请继续使用主站。

### Host routing in isolated deployments

Preserve Host and the original request target at the edge. Configure the edge IP in
`TRUSTED_PROXIES` and have it set `X-Forwarded-Proto: https`. Forwarded host values
never select a tenant. Only active names with current proof, certificate and owner
grant can serve a page. Unknown or inactive names receive 421 except for
[eligible retirement redirects](#downgrade-removal-and-abuse). An unsupported
path, method or different owner receives an empty 404. Unavailable policy returns
503. A paid event redirects to its main URL before collecting any information.

The outer page links to main and frames `/booking/frame/<booking path>?context=…`
on main. This isolated entry needs the matching web build. Its opaque, authenticated
context expires after 15 minutes and pins the organization, hostname, claim,
generation, event, canonical path and validated hints. The frame sends it as
`X-Hourmere-Booking-Context` on public booking requests. The server checks the
binding and grant in the same snapshot as event details, logos, slots and series
previews. Booking, group seat, series and waitlist writes and idempotent replays
recheck the binding under transaction locks. The main site's anonymous retry
scope and one-time manage token rules still apply. Frame responses are never cached.

A stale or mismatched binding returns an empty 404. Unavailable policy returns an
empty 503. Both signal the frame to stop with `X-Hourmere-Frame-Invalid: 1`.
Reload the outer page to start again or use **Open on Hourmere**. No write is
retried automatically.

隔离测试时，受信任的入口代理须保留原始 Host 和路径，并设置 HTTPS 转发协议。
只有已激活且证明、证书和权益均有效的域名才可显示所属空间的预约页。付费活动直接跳至主站。
表单在主站独立加载，链接上下文有效期为 15 分钟。过期后可刷新外层页面或选择
**在 Hourmere 打开**，系统不会自动重试提交。读取活动、徽标、时段和系列预览时会在同一数据库
快照中核对组织、域名、绑定代次、活动和权益。普通预约、团体预约、系列预约、候补操作和幂等
重放均在事务锁内复核。绑定失效或不匹配时返回空的 404，暂时无法核实权益时返回空的 503。

### Book through a custom domain

Use **Tab** to enter the booking form or reach **Open on Hourmere** below it.
The link opens the main booking page even if your browser blocks the frame.
The form works with third-party cookies blocked. Language and time preferences
stay in this visit. A suggested time is checked again before selection, and
eligible events still offer series booking. If the logo cannot load, you can
continue without it.

Save the private link on confirmation. **Manage booking** opens the main site
in a new tab for rescheduling or cancellation. **Cancel booking** and **Manage
series** also open on main. **Continue** opens the host’s destination in a new
tab only when selected. The outer page receives no booking details. If the
form becomes unavailable, use the main link to start again. Check for a
confirmation before submitting a new booking.

按 **Tab** 键进入预约表单，或移至下方的**在 Hourmere 打开**。即使浏览器拦截了表单，
仍可通过该链接前往主站。禁用第三方 Cookie 不影响预约，语言和时间偏好仅用于本次访问。
系统会先核实建议时段是否仍然可用。支持系列预约的活动仍可预约多次。徽标加载失败时可继续预约。

请在确认页保存私密链接。选择**管理预约**可在新标签页前往主站改期或取消。
取消预约和管理系列预约也在主站进行。只有主动选择继续，才会在新标签页打开主持人指定的网站。
外层页面不会收到预约详情。如果表单失效，请在重新预约前确认是否已收到预约确认，再通过主站链接继续。

### Manage a hostname in Settings

On the main site, select the intended space and open **Custom booking domain** under
**Personal settings** or **Team settings**. The panel appears only when the operator has enabled management, for
the personal owner or a team owner or admin. Cloud requires Pro or Team with
the feature allowed. Self-hosted installations need no paid plan.

1. Enter a previously unused subdomain without a scheme, port or path. Review
   the exact hostname before connecting. Parent-domain cookies may reach the
   edge, and issued certificates make the hostname public.
2. Copy the TXT name and value and the CNAME name and target into DNS. Keep both
   records published, without a proxy. Copy the one-time TXT value before leaving
   or switching spaces. **Rotate proof** replaces a pending value immediately
   or stages a replacement for a held name. Update the existing TXT record.
3. The visible panel checks status every 30 seconds and on return. **Refresh
   status** and **Retry** read status only. They do not trigger DNS checks.
   The stored claim state cannot confirm serving readiness. Keep sharing the
   main links while availability is unknown.
4. Share the main links before disconnecting or changing plans. Confirm
   **Disconnect domain** before removing both records. A Cloud downgrade that
   removes the grant automatically frees the slot. You can still inspect and
   disconnect any remaining claim. A retired name stays reserved for at least
   seven days. An upgrade requires a new claim and new proof.

在主站切换到目标空间，在**个人设置**或**团队设置**中打开**自定义预约域名**。请输入从未使用过的子域名，
核对后再连接。离开或切换空间前，请复制仅显示一次的 TXT 验证值。按页面提示添加
TXT 和直连的 CNAME 记录并保留两者。更换验证值时，待验证的旧值立即失效；
已保留的域名会暂存新值，请直接更新原 TXT 记录。页面每 30 秒及返回时查询状态。
刷新或重试只读取状态，不会发起 DNS 验证。无法确认可用性时，请继续分享主站链接。
请在降级或断开前分享主站链接，确认断开后再删除两条记录。云端失去权益后会自动腾出名额，
仍可查看和断开剩余申请。退役域名至少保留七天，升级后须重新申请和验证。

## Proof and lifecycle

Accept a dedicated, previously unused public subdomain. Normalize once for storage,
SNI, HTTP authority and lookup. Use lowercase ASCII DNS labels of 1–63 characters,
no edge hyphens, and fit the full TXT owner in 253 characters. Strip one terminal
root dot from DNS answers. Reject ambiguous web input including trailing dots,
ports, credentials, encoded separators, control characters, IPs and URL syntax.
Check the public suffix list including private suffixes and require a label above
the registrable domain. Reject local/reserved names, all operator-owned zones
(including the main site's registrable domain, ingress, mail and admin), and
Unicode and `xn--` labels in v1. Show the exact ASCII name before confirmation.
Review confusing ASCII lookalikes and impersonation reports manually. Require a
fresh host because old service workers can intercept navigation. Warn that broad
parent-domain cookies may reach the edge and that certificate names become public.

Use the generation and digest pattern in `S/sso-domains.ts:57-76,220-246` and
`P/db/migrations/0074_sso_configuration.sql:136-178` in **separate** storage.
Booking verification conveys no mailbox, login or SSO authority in either direction.

Publish the operator target first. These are example records for Cloud.

| Owner | Type | Value |
| --- | --- | --- |
| `_hourmere-booking.meet.example.org.` | TXT | `hourmere-booking=<random challenge>` |
| `meet.example.org.` | CNAME | `domains.hourmere.app.` |

1. Generate 32 random bytes per attempt. Store only a SHA-256 digest bound to
   purpose, instance, organization, canonical host and generation. The separate
   TXT owner avoids coexistence with the CNAME. Keep **both** records published.
   A stale CNAME, ACME success or another organization's public TXT cannot claim a name.
2. The worker queries trusted validating recursive resolvers with bounded response
   size, time and concurrency. Join chunks within each TXT record, require one
   unambiguous matching booking proof and a direct CNAME to the configured target.
   Reject aliases at the TXT owner, proxy flattening, loops and unexpected targets.
   Require the target's public A/AAAA answers to match operator ingress addresses.
   Never fetch a user-supplied URL, follow DNS to an arbitrary socket or accept
   a tenant-supplied resolver. Check restrictive CAA and broken IPv6 before ACME.
3. Perform DNS outside transactions. Lock the organization then the claim, compare
   revision, generation, expiry and current grant using database time, and atomically
   claim the globally unique hostname. Pending requests reserve no global name.
   Allow one outstanding attempt per organization. Disconnect before replacing an
   active host. Race losers receive a generic conflict. Stale worker completions
   cannot extend, resurrect or displace a binding.

| State | Entry and exit | TLS and HTTP |
| --- | --- | --- |
| Pending | Challenge expires in 48 h. The worker checks DNS automatically. Both proofs must pass before the deadline. Expire abandoned attempts. | No approval, page or link. |
| Verified | Reserve the name, start a 24 h proof lease and queue a controlled TLS probe. Retry transient issuance failures within budget. | Eligible for `ask` only while proof and grant are current. No public content until a trusted handshake succeeds. |
| Active | Probe the configured ingress IP with this SNI, verify chain, hostname and expiry, then recheck the same generation and grant before publishing. | Allow the matching page and new share links. Continue proof and certificate checks. |
| Suspended | Confirmed DNS mismatch/removal, proof lapse, expired TLS, emergency block or deletion pending. Stop on the first definitive negative. Notify the owner on main. | No approval, content or redirect. Require operator release for abuse and a fresh challenge for reactivation. |
| Retiring | Known downgrade, restriction, clear or voluntary disconnect. Retain a short-lived mapping only for safe redirects and cleanup. | No approval or new links. Redirect only under the conditions below. |
| Released | Remove the binding after cleanup and quarantine. | No routing. Any subsequent owner starts with a fresh generation and proof. |

Recheck both records every six hours with jitter, including before renewal windows.
Require two independent positive views for initial proof and lease extension.
Treat timeout, SERVFAIL or conflicting resolver views as unknown. Retry after
5, 15 and 60 minutes with
jitter, and never extend on uncertainty. During uncertainty withhold new issuance
and new links. Previously active content may continue only to the last proven
deadline. Check expiry on every decision even if workers stop. After expiry, old
TXT cannot revive a name. Account for resolver TTLs in the detection window.
DNS recycling that preserves both records cannot be detected by polling alone.
Cap each generation at one year, notify 30 days ahead and let the owner stage
one next-generation digest with its own 48 h deadline. Replace the TXT value in
place. During propagation, two old answers can extend only to the original cap,
mixed views are unknown and two new answers atomically promote the next generation
and discard the old digest. A lapse suspends service even during rotation.
Suspected transfer requires immediate suspension and a fresh proof. Never
automatically transfer a disputed binding.

### Verification worker configuration

The worker stays off without the instance's enabled custom-domain policy and
canonical target. Leave both DNS settings empty to keep verification off. For
an isolated rehearsal, set the same values on all roles. Use two independent
validating recursive DNS server IPs in `CUSTOM_DOMAINS_RESOLVERS` and the
complete list of public A and AAAA ingress addresses in
`CUSTOM_DOMAINS_INGRESS_IPS`. Both are comma-separated IP lists. Partial or
invalid DNS settings fail startup when the policy is enabled. A private
recursive resolver is allowed. An ingress IP must be public.

The `booking-domain-verifier-v1` job checks at most 20 due claims per minute
in a single exclusive batch. Both views share a five-second deadline per
claim. The worker compares the combined target addresses exactly, so publish
the same set to both resolvers. It never contacts a booking host. DNS runs
outside transactions. A crash leaves uncommitted checks due. A successful
check sets the next DNS deadline with up to 10% jitter. The verified state
is the handoff for TLS work. This job cannot activate a host or issue a
certificate.

Management issues the one-time TXT to the owner. The verification helper
hashes a JSON array of `hourmere-booking`, the main origin, organization ID,
canonical name, generation UUID and full TXT value. The queue never carries
a TXT record. Keep the current TXT published until replacing it in place.
Verified owners receive a main-site email when the annual proof has 30 days
left and on suspension. A suspended name remains held even if another
organization publishes a matching challenge.

## Ingress and certificates

**Current deployment.** `Caddyfile:1-20` filters URIs and headers globally and
proxies only `{$PUBLIC_URL}` to `{$APP_UPSTREAM:app:3000}`, preserving Host.
Plain Compose publishes loopback only (`docker-compose.yml:24-29,124-136`).
`docker-compose.proxy.yml:1-48` removes that port, trusts the fixed proxy IP,
runs `caddy:2.11-alpine` on TCP 80/443 and UDP 443, and mounts the file read-only
plus persistent `/data` and `/config`. The separate worker has no ingress
network (`docker-compose.worker.yml:7-27`). Cloud uses `https://hourmere.app`
as main. Verify the live Cloud ingress against this reference before rollout.

**Opt-in deployment.** Follow the [self-hosting instructions](https://hourmere.com/docs/self-hosting#custom-booking-domains)
to append `docker-compose.custom-domains.yml` to the bundled HTTPS selection.
It mounts `Caddyfile.custom-domains` in place of `Caddyfile`. The startup helper
hashes the mounted file on every run. Keep the exact main site and its ordinary automatic HTTPS.
Add a separate HTTPS catch-all with `tls { on_demand }`, explicit Let's Encrypt
ACME issuer for customer names, global `on_demand_tls` pointing `ask` at a
private listener, and `servers { strict_sni_host on }`. Validate the adapted
configuration against these requirements. Preserve the log filter, proxy trust and
volume mounts. Keep the default single-host installation unchanged. Never generate a site block
from tenant input. A custom reverse proxy must provide the same boundaries.

Run `node scripts/custom-domain-capacity.integration.ts` and
`node scripts/custom-domain-edge.integration.ts` on a Docker test host with the
repository dependencies and cached `node:26-slim`, `haproxy:3.2-alpine` and
`caddy:2.11-alpine` images. The isolated Compose project publishes no ports. It validates the real
file offline, then uses internal issuers, the real private listener with fake
admission decisions and a synthetic public upstream. It recreates the proxy
and verifies cold load and renewal against the same test CA. It also checks
that retirement permits a cached redirect but no HTTP upgrade or cold load.

* Use a dedicated unpublished listener such as `app:9081` on ingress. Authorize
  only the exact proxy socket peer, with network isolation and mTLS across hosts.
  Neither public site proxies to that port. Deny the internal path on the public
  listener before static fallback. No forwarded client identity for this check.
* `GET /internal/tls/ask?domain=meet.customer.org` accepts exactly one valid
  name. Return empty `204` only for a live verified or active binding with
  fresh proof, effective grant, no block and permission under issuance budgets.
  Otherwise return `403`, `429` for throttling or `503` on failure. No redirects,
  default success or stale positive cache. Target single-digit milliseconds with
  an indexed local DB lookup and short timeout. No DNS, probes, provider calls
  or application sessions during a handshake. See [Caddy ask](https://caddyserver.com/docs/caddyfile/options#on-demand-tls).
* Route HTTP-01 and TLS-ALPN-01 challenges to Caddy itself. For other HTTP,
  allow only an approved host and safe booking path to upgrade to HTTPS.
  Suppress automatic catch-all reflection of arbitrary Host values. Require
  strict SNI/authority agreement on HTTPS, including HTTP/2 and HTTP/3.
  Keep TLS and HTTP authorization separate. A cached certificate can outlive a
  grant and a cold cache may require approval even for existing material.
* A controlled handshake warms the cache before publishing. Run it from the
  ingress side or a web process with a configured fixed destination, never from
  a worker assuming it shares the proxy network. Probe every active name daily,
  including idle domains. Let Caddy manage renewal and keys, track actual
  `notAfter` and renewal failures and alert at 14 and 7 days remaining.
  Test the pinned image's cold-load, retry and renewal permission behavior before
  rollout. Do not assume one `ask` per order or per renewal. Reconcile the set of
  managed certificates with eligible bindings independently of HTTP traffic.
  See [on-demand TLS and issuer fallback](https://caddyserver.com/docs/automatic-https#on-demand-tls).

### Private TLS service in the web process

The application side of TLS approval is implemented and **off by default**.
Keep it off until verification, edge isolation and the rollout checks are in
place. HTTP routing checks the active binding separately on every request.

* The listener and probe queue start only on `web` or `all` with
  `CUSTOM_DOMAINS_ENABLED=true` and the DNS worker settings configured. Restart all web processes after switch changes.
  Use an HTTPS `PUBLIC_URL` and the distinct canonical ingress hostname in
  `CUSTOM_DOMAINS_TARGET`. Add other operator zones, including admin domains,
  to comma-separated `CUSTOM_DOMAINS_RESERVED_ZONES`. Main, ingress and the
  configured sender domain are excluded automatically.
* Bind `CUSTOM_DOMAINS_ASK_ADDRESS` to one private or loopback address on the
  isolated ingress network. `CUSTOM_DOMAINS_ASK_PORT` defaults to 9081.
  `CUSTOM_DOMAINS_PROXY_IP` is both the sole permitted socket peer and the
  fixed private or loopback destination for TLS probes on port 443. Never
  publish the listener. Cross-host operation requires a separate authenticated
  mTLS transport. The public app always refuses the approval path.
* The private listener accepts only the raw GET target shown above, folds
  ASCII case and rejects extra parameters, escapes and trailing dots. It
  allows eight simultaneous lookups with a 500 ms response deadline and a
  separate database pool. It caches only misses, up to 1,024 for 200 ms.
  No handshake creates a claim, buys a window or initiates a network check.
* The queue polls verified names and due active certificates separately.
  After seeing verification it lets previous misses expire across replicas,
  checks the grant under the organization lock and reserves a window before
  probing. Share the same authentication secret for purpose-separated quota
  hashes and use a single ACME account across replicas. Multiple asks during
  one initial window share its charge. An eligible verified name without a
  live window receives 429. Active certificate loads need fresh proof, grant
  and certificate validity but spend no initial budget.
* A successful pinned handshake must present a trusted chain with an exact
  DNS SAN. Before publishing, the queue checks the current grant and matches
  the policy revision, claim version and window token. Failed attempts close
  the window without refunds. Generation-scoped audit events enforce a shared
  five-to-six-minute retry delay. Active probes become due after 23 hours.
  Monitor aggregate 14-day warnings and 7-day errors every 12 hours, including
  the last known expiry when a probe fails. These observations cannot count
  actual CA orders or replace edge monitoring of issuer errors and retry hints.

### Capacity and abuse controls

All replicas share a five-challenge budget per organization per 24 hours.
Manual checks are not exposed. The reserved budgets for a future manual check
are one per minute per claim and 20 per hour per source IP.
Apply bounded handshake concurrency, per-IP limits and
a global circuit breaker at ingress **before** `ask`. Its peer is always the proxy.
Limit unknown-name lookups with a bounded negative cache, invalidate on verification
and shed excess work before consuming the booking pool.

In the opt-in overlay HAProxy inspects the TLS ClientHello before Caddy.
Only the main SNI bypasses the customer limits. Each source IP gets up to 20
concurrent customer connections and 60 per 10 seconds. The edge admits at
most 512 concurrent customer connections. Above 200 per second it refuses
customer connections until 10 seconds after the last overload. Caddy accepts
PROXY v2 client addresses from the exact TCP gate only. Verify source addresses
at the edge. Disable QUIC to prevent bypass. Coordinate limits upstream when
using multiple edges.

Each web listener also stops querying the database and pauses new issuance
for 30 seconds after five consecutive unavailable decisions (including
timeouts). One trial request checks recovery. Normal denials and quota
responses do not count as outages. Existing maintenance probes run separately.

Queue new activations, coalesce by exact name and grant short issuance windows.
Start with 100 new names per ACME account per three hours, 20 per registrable
domain per week and two initial attempts per name per hour. After a failed
attempt close the window, reconcile actual orders/failures and back off with
jitter. Reserve separate capacity for renewals and existing certificate loads.
These application limits cannot count Caddy's internal retries exactly. Watch
CA errors, stop admitting new names near limits and honor `Retry-After`.

[Let's Encrypt production limits](https://letsencrypt.org/docs/rate-limits/)
are token buckets. Recheck before rollout. Budget for 300 new orders per account
per 3 h, 50 certificates per registered domain per 7 days and 5 per exact
identifier set per 7 days (both global across accounts), and 5 failed
authorizations per identifier per account per hour. Other users of the same
registered domain consume shared capacity. Eligible ARI replacements are exempt.
Do not assume every retry or renewal qualifies. Revocation does not refund quota.
Keep one durable account, one certificate per host and persistent key storage.
Use a local ACME fake in CI and isolated staging for operator rehearsals.
Request higher limits ahead of bulk onboarding, never rotate accounts to evade them.

## Request and browser boundaries

1. **Classify before dispatch.** At ingress reject absent, duplicate, conflicting
   or malformed authority, absolute-form tricks and unexpected ports. Normalize
   the default HTTPS port consistently. Strip forwarded host and internal routing
   headers, retain the original validated Host and set forwarded protocol and
   client address only at the trusted edge. Require the configured proxy peer for
   custom traffic. `S/client-ip.ts:29-73` establishes IP trust only. Check the
   authority again before `S/app.ts:739-756,879-898,1024-1077` can dispatch to
   auth, API, static assets or the general SPA. Route the exact main host normally
   and preserve the loopback-only health check (`Dockerfile:40-43`). Unknown
   authorities get a generic 421 or TLS refusal, never the main site.
2. **Resolve host and path together.** For a custom page, require an active
   binding and a canonical `publicBookingPath`. Reject encoded separators, dot
   segments and ambiguous decoding before URL normalization. Look up the actual
   event and owner with the semantics of `P/scheduling/src/availability.ts:638-650`.
   Require owner equality in the same consistent read. A team member's personal
   event cannot be served on the team's host. Use a uniform 404 for foreign,
   absent or unsupported paths and 503 for unavailable policy. Return no
   organization IDs, plan details, reflected hostnames or cross-tenant metadata.
3. **Keep the form on main.** The outer page has no executable script. It frames
   a dedicated main route with the normalized path and an opaque binding
   generation reference. The reference is public context, never a credential.
   Resolve it again server-side and derive the sole allowed frame ancestor from
   that live record. Pin the event ID as well as the binding generation in the
   frame's short-lived signed context. Reissue only after another successful lookup.
   Use a booking-only entry point without the general SPA router. Pin the
   initial document address and force a new server admission on any path or
   query change, including history navigation. The existing reload guard
   covers only widgets (`W/App.tsx:254-265,342-351`).
   Restrict framing to this dedicated response. No third-party parent can nest
   the outer page. Never add the custom host to the general widget allowlist.
   Treat this as a distinct full-page mode. Today direct slot hints require a
   top-level window and widget mode suppresses recurrence
   (`W/public/BookingPage.tsx:183-191,399-400`). Carry only validated language
   and paired `start`/`durationMinutes` hints into the signed context. Recheck
   exact availability before preselection. Preserve eligible series and leave
   ordinary widget restrictions intact.
4. **Recheck at use.** Carry that context on main-origin form requests for event
   details, branding, slots, preview, creation, series and waitlist. Verify its
   integrity and scope, live binding, owner, event and policy before returning
   data, including cached logos and idempotent replays. Check under the write
   transaction's locks before effects. Reuse public scheduling services, rate
   limits, body limits, idempotency and privacy rules (`S/routes/public.ts:812-848,908-929,977-1022,1103-1164`).
   Guard early group replay too (`P/scheduling/src/bookings.ts:1545-1608`).
   A stale frame must stop and offer a fresh main link, never silently retry a
   POST elsewhere. Ordinary unbound main requests keep their existing contract.
5. **Isolate origins.** Strip Cookie and Authorization on the customer leg and
   suppress Set-Cookie there. Keep main cookies host-only, Secure and HttpOnly
   with existing SameSite policy. Never widen Domain or depend on third-party
   cookies. Use credential-omitting same-origin public fetches in the frame,
   ignore ambient sessions for that form and require exact main Origin and JSON
   on its writes. No credentialed CORS, wildcard origin or new auth trust.
   Preserve session CSRF checks, Better Auth base URL, OAuth redirect allowlists,
   state, PKCE, MCP issuer and audience (`S/caller.ts:13-21,57-65`,
   `S/server.ts:1325-1334`, `P/auth/src/index.ts:413-446`,
   `P/auth/src/mcp-oauth.ts:87-90,453`). No return-to supplied by Host or query.
6. **Constrain both documents.** Outer CSP defaults to `'none'`, permits
   `frame-src` only for main and a fixed hash for layout CSS, and denies
   ancestors, forms and base URLs. Set X-Frame-Options DENY there. Use the
   existing self-only application CSP inside, replacing `frame-ancestors` and
   removing DENY only for the validated frame (`S/security-headers.ts:25-38,162-174`).
   Use no-referrer, nosniff and no-store for both, including errors. Bypass
   shared HTML caches, never key content by path alone. No service worker or
   HSTS preload/includeSubDomains on customer names. Send no tokens, answers,
   booking data or redirect targets to the outer page, even via postMessage.
   Open manage links and explicit Continue actions outside the frame with
   `noopener noreferrer`. Keep the saved continuation validation and replay
   snapshot (`docs/data-model.md:1128-1156`). No automatic success navigation.

### Link policy

Use a server-side helper with the persisted organization, event and link purpose.
Keep `PUBLIC_URL` immutable. **Main is the permanent canonical URL** for search,
recovery and private actions. An active alias is the preferred public share URL.
Never derive either from an inbound header. Generate absolute links from a trusted
origin plus validated path components. Resolve again at generation or send time,
including queued work after downgrade. Do not rewrite previously delivered mail.

| Producer | Rule |
| --- | --- |
| Share, copy and email snippets | Replace the current browser-origin assumption (`W/paths.ts:55-64`). Use the active alias for reusable event links, including plain text and HTML slot suggestions. Preserve validated `start` and `durationMinutes` (`P/scheduling/src/open-time-snippets.ts:141-165`, `P/core/src/slot-snippet.ts:237-238,355-364`). On failure or for paid events use main. |
| Metadata | Point `rel=canonical` and `og:url` to main without query. Use the configured main image endpoint (`S/event-og-preview.ts:199-209`). Preserve listed-only preview lookup (`P/scheduling/src/availability.ts:660-668`). No discovery metadata for hidden events. |
| Notifications and ICS | Keep confirmation, reminder and change links such as `/booking#token=…` and `/app/bookings/…` on main (`P/notifications/src/index.ts:427-435,1457,1511`). Preserve sender, organizer, join URL, location, root UID `@hourmere` and SEQUENCE across reschedules and cancellation. Neither emailed nor downloaded ICS needs a new URL or management secret (`P/notifications/src/index.ts:154-155,1372-1378`, `P/mail/src/ics.ts:152-171`, `W/public/ics.ts:1-4,58-75`). |
| Embeds | Keep both snippet URLs on main (`P/core/src/embed-snippet.ts:28-42`). Resolve any “open full page” link inside the frame at use time. Preserve exact parent, source, rotating ID, restrictive sandbox and opt-in navigation handshake (`W/embed/widget.ts:160-173,251-294`). Use the same owner policy for admission and CSP (`S/app.ts:783-795`, `S/organization-embed.ts:49-63,82-104`). A domain grant never grants `embed.widget`. Existing snippets need no change. |

### Sharing a saved event

With the default `CUSTOM_DOMAINS_ENABLED=false`, links stay on main. When
enabled, **Copy link** checks the saved event’s current domain each time.
Opening the page from the dashboard or widget also checks at click time.
Slot suggestions in the dashboard, REST, MCP and CLI follow the same rule.
If a worker reports uncertain DNS, the name stops appearing in new links even
while its last valid lease still permits existing traffic. After a change, generate
a fresh snippet before sending it. Links already sent or pasted cannot be updated.

For a saved event, `GET /api/v1/booking-link` takes its UUID `eventTypeId`,
canonical `path` and `purpose=share` or `purpose=slot`. The response is a
non-cacheable `{url}` with no hints. An ineligible, unavailable or mismatched
event gets the main address. This public lookup grants no booking or management
authority. The main-only `/booking/open/…` link used by the widget resolves the
current public page at click time and carries no parent data into the destination.
Keep both URLs in saved widget markup on the same main origin.

启用自定义域名后，复制预约链接、生成可选时段和打开完整预约页时，系统会重新检查活动所属
空间的域名、权益与证书。付费活动、权益失效或 DNS 检查结果不确定时，新链接使用主站。
已经发出的链接不会自动更新，发送前请重新生成时段建议。嵌入代码中的脚本和预约地址应始终
使用同一个主站域名。无需在更换域名后替换原有代码。邮件中的管理、取消和改期链接始终指向主站。

## Downgrade, removal and abuse

On a known loss of grant, transition the binding in the entitlement write
transaction (`S/organization-entitlements.ts:96-121`). Recheck independently
on each read so a delayed worker cannot keep a domain live. Stop publishing
the alias and deny `ask` immediately. Keep bookings, baseline notifications,
main URLs and management rights intact (`docs/entitlements.md:209-227`).
An upgrade requires explicit reactivation and fresh proof.

For up to **24 hours** after ordinary disconnect or downgrade, while the previous
proof is unexpired, both DNS records still match, and a valid cached certificate
is available, answer only matching owner-checked public page GET/HEAD requests
with a no-store **302** to the same main booking path. Revalidate DNS during
retirement without extending the deadline. Rebuild Location from main, allow
only validated slot and language fields and set an explicit empty fragment so
browsers do not inherit a caller's fragment. Never forward input URLs, arbitrary
queries, credentials or writes. No redirect on proof loss, unknown status,
security suspension, organization deletion or operator stop. A changed DNS
record, cold cache or expired certificate can prevent even this redirect.
Communicate the main alternative before planned removal.

End service first, then remove the customer CNAME and TXT. Quarantine a retired
name for seven days and until cleanup completes. A retiring name remains
exclusive but frees the organization's slot for a different hostname.
Age out unresolved suspensions
into quarantine after seven days unless under operator hold. Reuse requires a
new claim and new TXT. On purge remove tenant references and keep only the
minimum time-limited cleanup record. Do not restore approvals from backups.
A stale CNAME must resolve to a deny-by-default service, never a claimable
third-party target. Retain control of retired ingress targets.

Cancel pending probes and renewal work. Reconcile certificates by exact name
and generation, including late orders. After the redirect window, evict cached
material and remove the exact certificate, private key and metadata from managed
storage under exclusive maintenance. For stock Caddy without safe live eviction,
drain and stop the affected proxy, verify no newer owner or shared certificate,
use a tested version-specific offline cleanup procedure, restart and verify
denial plus main and neighboring site health. Never delete a volume, unrelated
keys or ACME account. Encrypt backups and age out copies under retention.
Revocation is a separate incident action for compromise or misissuance.
Removal cannot erase public certificate transparency history or recall old links.

### Applying a hold and retiring a name

For a suspected transfer, impersonation or abuse, block the affected hostname
at ingress immediately. Drain the old processes. Add the **exact** subdomain to
`CUSTOM_DOMAINS_HELD_NAMES` (comma-separated, no wildcards) on all web, worker
and maintenance processes. Restart them together. Before opening listeners
Hourmere discards pending and staged proofs for these names, suspends live
bindings, queues owner notices and ends any redirect. Keep this list outside
the database and reapply it on restore. A hold prevents new challenges, aging
and reuse, including after disconnect or organization purge. It leaves sibling
names alone. Remove the entry and restart only after operator review. The
owner must still prove control again.

A downgrade to Free, restriction of `domain.custom` or plan clear commits the
retirement with the policy change, even if the instance switch is temporarily
off. A pending claim is discarded. A suspended name normally enters quarantine
after seven days. Account deletion stops the personal binding and team deletion
stops the team's binding immediately, including redirects. Cancelling deletion
does not restore proof or renewals. Purge detaches the quarantine record.

Only an HTTPS request with a cached certificate can receive a redirect. The
worker first needs a new positive two-resolver check after retirement. The
redirect stops while a check is overdue or inconclusive. Confirmed loss of either
record permanently ends that redirect. DNS checks cannot extend the original
lease. A cold handshake may fail even while an old link works in another browser.
Schedule [offline certificate cleanup](custom-domain-cleanup.md) after the window
and reconcile again before release. Without a successful cleanup the name
remains reserved.

疑似转让、冒用或滥用时，请立即在入口封锁该主机名，停止旧进程。在所有角色和维护环境的
`CUSTOM_DOMAINS_HELD_NAMES` 中加入完整子域名，以逗号分隔，然后一起重启。封锁会清除
旧证明、停止跳转并阻止重新申请，不影响相邻域名。恢复备份时也须保留封锁名单。人工复核后
才能移除并重启，域名持有人仍须重新验证。删除账号或团队会立即停用相应域名，撤销删除不会
恢复旧验证。普通退役须经两方 DNS 复核且证书仍有缓存，才可能在原证明期限内跳转，最长
24 小时。请使用主站链接。隔离期结束前后均需按[离线清理流程](custom-domain-cleanup.md)
核对证书，未完成清理不会释放域名。

## Operator runbook and cost

1. **Prepare.** Keep switches off. Migrate on an isolated deployment, check
   worker schedules, main health and matching configuration. Reserve a stable
   target with public ingress addresses. For bundled Compose use IPv4 A only
   (`README.md:146-178,543-549`). Expose only TCP 80 and 443 on the
   custom-domain overlay. Keep Caddy private and UDP 443 closed.
   Keep Caddy storage persistent and backed up. Verify CAA permits the issuer.
   Validate the selected file in the pinned image, then use
   `./scripts/compose-up.sh -d --wait` with the appropriate build/image selection.
   Expect a brief proxy restart on file changes. Keep the Caddy admin API private.
2. **Canary.** Rehearse with a controlled domain and staging issuer in separate
   storage. Check `dig +short TXT _hourmere-booking.meet.example.org` and
   `dig +short CNAME meet.example.org` privately. Inspect target A/AAAA,
   chain, SAN and dates with a TLS client sending the exact SNI. Test main
   and branded bookings with cookies blocked, both widget modes, wrong owner,
   spoofed forwarding, mismatched SNI, public access to the approval path,
   DNS loss, downgrade and restart. Only then enable a small Cloud cohort.
3. **Operate.** Monitor proof age, due-job lag, approvals by outcome, lookup
   latency, orders, authorization failures, expiry, redirect and cleanup backlog.
   Use aggregate labels and restricted audit IDs. Keep raw names out of metrics,
   redact SNI and ask errors where necessary and never log proofs, URIs, cookies
   or Location. For pending checks inspect propagation, TXT chunking, flattening
   and worker lag. For TLS faults inspect CAA, port reachability, stale AAAA,
   account limits and persistence before retrying. Never reset storage to retry.
4. **Contain and roll back.** For phishing, transfer or proof loss, block the
   host and invalidate approvals immediately, preserve minimal audit evidence,
   notify the verified owner via main and require new proof after review. For a
   fleet incident disable serving and issuance first, verify main fallback, then
   restore the single-host config with the digest helper. Keep storage and run
   cleanup. After restore, replay deletion exclusions before startup
   (`docs/cloud-deployment.md:89-96`), invalidate old leases, reconcile current
   policy and ownership and warm only reverified hosts.

Let's Encrypt has [no certificate fee](https://letsencrypt.org/about/).
Customers maintain their own domain and DNS. No dedicated IP or paid certificate
per tenant is planned. With 1,000 active hosts, four checks/day × two resolvers
× two records gives about 16,000 DNS lookups/day before target checks and
retries, plus 1,000 daily TLS probes. At 100 activations per three hours, queue
roughly 30 hours for a 1,000-host launch at a steady pace, longer under shared
limits. Budget for handshake CPU, indexed policy reads, certificate storage and
encrypted backups, monitoring, abuse handling and DNS support. Measure those
costs during the pilot before increasing limits. Multiple edges require coordinated
ACME challenges, locks and shared secure storage before scaling out.

## Implementation contracts

The [claim and operations tables](data-model.md#booking-domain-claims) ship in
migrations 0220 and 0221. Applying them does not enable custom domains.
Use the following acceptance checks before approving a rollout.

| Work | Deliverable and acceptance | Migration |
| --- | --- | --- |
| Claim storage | Private `booking_domains` with organization FK, canonical name, immutable ID, generation, revision, current and staged digests, deadlines, state, check outcome, TLS observations and due index. Enforce valid shapes, one live claim per organization and one exclusive verified/held name globally. Unverified attempts cannot squat. Race two owners and reject stale generations. | 0220 |
| Operational storage | Durable quota windows, issuance leases and bounded quarantine/cleanup records surviving organization purge without retaining tenant identity. Serialize reuse against held names. Test quota races, expiry, purge and restore. For both migrations ship catalog expectations, constraint coverage, predecessor preservation, fresh/no-op migration tests and DB types. | 0221 |
| Entitlement and management | Add switch, resolver, discovery, session-only OpenAPI operations, parity entries, generated API types and audit. Test Cloud tiers, null, override, self-host, unknown, SSO, foreign space and stale revision. | None |
| Verification worker | Issue, rotate and recheck TXT plus CNAME, expire leases and notify. Test fake DNS disagreement, replay, takeover, blocked targets and stopped workers. | None |
| TLS admission | Private indexed `ask`, quotas, activation queue and pinned probes. Test malformed names, direct callers, unavailable DB, concurrent handshakes, expired proof and downgrade during issuance. | None |
| Edge integration | Opt-in Caddy/Compose config, digest handling and trusted ingress. Exercise fake ACME issuance, renewal, restart, SNI mismatch, redaction, main health and unreachable internal routes. | None |
| Host routing | Dispatch before SPA, scope pages and metadata by owner, render the isolated shell and validate frame context. Test personal/team, hidden events, paid fallback, reserved paths and spoofed headers. | None |
| Booking services | Carry and validate binding context on reads, writes and replays. Test cross-tenant logos, slug reuse, downgrade races, group, series and waitlist. Keep main callers unchanged. | None |
| Browser flow | Dedicated main form, anonymous requests, CSP and private action handling. Test branded slot suggestions, series, history navigation, blocked cookies, denied framing, no data leakage, accessible fallback, success links and cancellation. | None |
| Share and embed | Centralize purpose-based URLs. Test main and branded shares, slot links, worker downgrade, ICS identity, old widgets and hostile parents. | None |
| Management UI | Add English and Simplified Chinese setup, copyable DNS records, status, retry, rotation, disconnect and warnings. Test unknown readiness, lost access and space switches. | None |
| Retirement | Wire plan changes, deletion, redirects, cleanup and abuse holds. Test cached and cold TLS, lost DNS, safe Location, late renewal and unrelated certificate survival. | None |
| Release | Publish operator and user guides, run the staging canary, restore and rollback drills, verify quotas and incident alerts. Require explicit operator enablement. | None |
