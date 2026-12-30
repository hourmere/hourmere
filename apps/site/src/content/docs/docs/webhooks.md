---
title: Booking webhooks
description: Configure signed outbound booking webhooks and their delivery limits.
---

Webhooks are optional outbound signed notifications for booking creation, rescheduling and
cancellation, plus private attendee no-show changes. They use the same booking services
for public pages, REST and MCP, independently of Google, Microsoft, mail and billing.
REST, MCP and the CLI can all list, create, update and delete endpoints, rotate signing
secrets, end a rotation grace period, and read delivery history.
The private [Zapier app](/docs/zapier) and the trigger
in the [n8n community node](/docs/n8n) use these endpoints to subscribe and unsubscribe
automatically. [Make recipes](/docs/make) give manual module settings for
`booking.created` and `booking.cancelled`. [Slack notifications](/docs/slack) provide a
separate incoming-webhook destination in **Integrations**, reusing this delivery machinery.

## Manage endpoints in Settings

Select the space you want to manage. Open **Personal settings** or **Team settings**,
then **Integrations → Webhooks**. The list shows each endpoint's destination origin, ID, events and enabled or
paused configuration. A space can have up to ten endpoints, including paused endpoints.
To change a destination URL, create a replacement and update any workflow that references
the old endpoint ID before deleting it.

Copy the signing secret to your receiver's secret store when you create an endpoint or rotate
its secret. The dashboard displays it once, until you dismiss it or leave the view. The
rotation dialog defaults to a 24-hour grace period and offers **Switch immediately (0 hours)**.
Before deleting, check the endpoint ID and confirm that you can lose its retained delivery
history. If a write
cannot be confirmed, refresh the list and verify the endpoint ID before taking another action.

Open **Delivery history** on an endpoint to inspect its records from the last 30 days,
newest first. The history shows whether each delivery is pending, delivered, failed or
skipped, along with attempt counts, timestamps, HTTP status and a safe error label when
available. A pending delivery may already show a failed attempt. Use **Load older
deliveries** to continue, or **Refresh history** to start again at the newest records
when the page is unavailable. History contains delivery metadata only.

中文：切换到目标空间，在**个人设置**或**团队设置**中打开**集成 → Webhook**。列表显示目标站点、端点 ID、
订阅事件及启用或暂停状态。每个空间最多有十个端点，包含暂停的端点。更换目标 URL 时，请先
新建端点，再更新引用旧端点 ID 的工作流，最后删除旧端点。创建或轮换后，请立即将仅展示一次的
签名密钥复制到接收端的密钥存储。控制台默认提供 24 小时宽限期，也可以立即切换。删除会永久清除保留的投递
记录。若无法确认操作结果，请刷新列表并核对端点 ID，再采取下一步操作。

选择端点的 **投递历史**，按从新到旧的顺序查看最近 30 天的记录。记录显示待投递、已投递、
投递失败或已跳过，以及尝试次数、时间、HTTP 状态码和可用的错误标签。待投递记录可能已有失败的
尝试。选择 **加载更早的投递记录** 可以继续浏览。若当前页无法访问，请选择 **刷新投递历史**，
从最新的记录重新开始。投递历史仅显示元数据。

## Enable and configure

Set `WEBHOOKS_ENABLED=true` and an independent `WEBHOOK_ENCRYPTION_KEY` containing exactly
32 random bytes in base64 (`openssl rand -base64 32`). Set both identically on web and worker
processes, keep the encryption key stable and back it up securely. Do not reuse calendar or
authentication keys. The default is disabled: no events or snapshots are captured, and
enabling does not backfill past bookings. Turning the global switch off also skips queued
deliveries when a worker sees them. This switch also controls Slack capture, test enqueue
and delivery. Keep a worker running for delivery and retention cleanup.

Verified personal owners and current team owners/admins can manage webhooks in their
acting organization. Each endpoint can receive events about that entire organization,
so ordinary team members and hosts receive `insufficient_role` with an API key or MCP OAuth
grant. The service takes the acting organization from the caller's credentials and checks
current verified membership and role before granting access.

API keys need `read` or `full` scope to inspect webhook metadata and deliveries, and `full`
to configure webhooks, rotate a signing secret or end its grace period. Disallowed scopes get `insufficient_scope`
(HTTP 403 in REST). An authorized `mcp:tools` OAuth grant can call the webhook MCP tools with
the same organization and role checks. See [API key scopes](/docs/api-keys) for the generated
operation table.

Cookie-session writes require `X-Expected-Organization-Id` set to the organization where
the action started, including personal organizations. List and delivery reads accept the
same header optionally; omitting it preserves current-organization reads. A stale expected
team that the caller still owns/administers returns `409 organization_context_changed`;
reload before retrying. On writes, the caller's own expected personal organization also
receives that 409 after switching to a team. Inaccessible expected teams and another user's
personal organization receive uniform `403 team_management_access_denied`. Reads with any
different expected personal organization retain 403. Ordinary-member session writes use
`team_management_access_denied`, as do reads with the header; reads without the header and
API-key requests retain `insufficient_role`. Missing or malformed write context returns the
same 409 as event-type writes; malformed read context returns 403. The service checks write
context again inside its locked transaction. API keys ignore this header and keep their
stored organization. See [browser organization context](/docs/api-conventions#browser-organization-context).

| Method and path under `/api/v1` | MCP tool | CLI command | Purpose |
|---|---|---|---|
| `POST /webhooks` | `create_webhook` | `webhooks create` | Create from `{ url, events, isActive? }` and receive `{ webhook, secret }` once |
| `GET /webhooks` | `list_webhooks` | `webhooks list` | List up to ten endpoints with metadata only |
| `PATCH /webhooks/{id}` | `update_webhook` | `webhooks update` | Change `events` and/or `isActive` and return endpoint metadata |
| `POST /webhooks/{id}/rotate-secret` | `rotate_webhook_secret` | `webhooks rotate-secret` | Switch immediately or choose a grace period and receive `{ secret, graceEndsAt }` once |
| `POST /webhooks/{id}/end-secret-grace` | `end_webhook_secret_grace` | `webhooks end-secret-grace` | Remove the previous secret and resume single-signature delivery immediately |
| `DELETE /webhooks/{id}` | `delete_webhook` | `webhooks delete` | Delete the endpoint and all retained deliveries |
| `GET /webhooks/{id}/deliveries?after=…` | `list_webhook_deliveries` | `webhooks deliveries` | At most fifty delivery metadata rows, newest first, each with a required UUID `bookingId` |

Use the endpoint list to look up an ID. Test your receiver by creating a booking that
triggers a subscribed event. Signed booking webhooks have no dedicated detail or test-send operation.

MCP listing takes `{}`. MCP and CLI return the same metadata as the REST list in
`{ data: [...] }`. For CLI creation, supply the JSON arguments via `--input FILE` or
`--input -`. Use standard input when the destination URL contains a credential.
Use `--output FILE` to save the response to a new private file or explicit
`--json` to send it to standard output. Route the signing secret directly to private storage.

MCP and CLI update take the endpoint `id` and at least one of `events` or `isActive`.
Deletion takes `{ id }` and returns `{ "deleted": true }`; REST returns `204 No Content`.
The CLI requires `--yes` to delete. Rotation takes `{ id, gracePeriodHours? }` in MCP and
CLI. The CLI requires the same private output options as creation. Ending grace takes
`{ id }` in MCP and CLI and returns `{ "ended": true }`. REST returns `204 No Content`.
Update, delete, rotation, end of grace and history return `webhook_not_found` for a missing
endpoint or one outside the credential's organization. See
[CLI webhook examples](/docs/cli#manage-booking-webhooks).

中文：Webhook 列表和投递历史支持 `read` 或 `full` 密钥，创建、更新、删除、轮换签名密钥和提前结束宽限期需要 `full` 密钥。操作仅针对凭证所属的
个人或团队组织，调用者须为个人所有者或当前团队所有者／管理员。创建仅返回一次签名密钥，
轮换也只在本次响应中返回签名密钥。CLI 可用 `--output` 将创建或轮换结果写入新建的私有文件。
更新可修改订阅事件和启用状态，目标 URL 固定。移除目标白名单条目后，仍可仅传
`isActive: false` 暂停。删除会一并清除保留的投递记录，CLI 需加 `--yes` 确认；
不存在或属于其他组织的端点均返回 `webhook_not_found`。
没有单独的端点详情或测试投递操作。请从列表查找端点 ID，并通过触发已订阅事件的预约验证接收端。
工作流默认开启。设置 `WORKFLOWS_ENABLED=false` 后，创建或更新端点并新增
`workflow.executed` 订阅会返回 `404 workflows_disabled`，创建时优先于 `409 webhooks_disabled`。

`events` must be a nonempty, duplicate-free subset of `booking.created`,
`booking.rescheduled`, `booking.cancelled`, `booking.reschedule_requested`,
`booking.reschedule_request_expired`, `booking.attendee_no_show_changed` and `workflow.executed`.
Workflows are enabled by default. With `WORKFLOWS_ENABLED=false`, adding
`workflow.executed` on creation or update returns `404 workflows_disabled`. On create,
that takes precedence over `409 webhooks_disabled`. An existing subscription can be kept or removed.

Request events add `data.requestId`, keep `data.status` as `confirmed`, and omit notes and management links.
Each replacement request has its own delivery identity. There are at most ten endpoints per organization.
The URL is immutable: create a replacement endpoint to change the destination. By default,
URLs require HTTPS on port 443, a fully qualified public DNS hostname, no user information
or fragment, and at most 2048 characters. The public hostname policy excludes single labels
and names under `.local`, `.internal`, `.localhost`, `.home.arpa`, `.service.arpa`, `.alt`,
`.test`, `.example`, `.invalid` or `.onion`. Private, loopback and special-purpose destinations
are refused unless the operator explicitly allows an eligible private destination below.
Syntax and the current operator policy are checked when creating an endpoint and updating
its subscription/active settings. An update containing only `isActive: false` (plus the ID
for MCP and CLI) can always pause an endpoint, including after its allowlist entry is removed.
All other updates recheck the policy. An attempt to a destination that policy now forbids
is blocked before sending.
DNS is checked on every actual delivery. Registration does no DNS
lookup or verification request: accepted configuration does not prove availability, and
rejected creation/update errors do not disclose whether an internal hostname exists.
Treat any credential in your destination's query as sensitive, even though Hourmere never
includes it in delivery errors or logs.

The signing secret is `whsec_` followed by 32 random bytes in base64url. Copy it directly
into the receiver's secret store when creating or rotating. List and delivery history omit it.
Only authenticated AES-256-GCM ciphertext is stored, bound to the endpoint and
organization. Changing the environment encryption key makes existing secrets unreadable.
Restore the original encryption key if possible. If it is lost, choose an immediate switch
for each endpoint under the replacement encryption key, then install the new signing secret
at the receiver. If you already started a grace period with an unreadable previous secret,
end grace immediately so delivery can resume with the current secret.

### Operator-trusted private destinations

Self-hosters may set `WEBHOOK_PRIVATE_TARGETS`, empty by default, to at most 32
comma-separated entries. **Hourmere Cloud MUST NEVER set this setting.** The Cloud profile
rejects a nonempty list at startup. `HOSTED_SIGNUP_URL` is attribution only. Each
self-hosted process with a nonempty allowlist emits a startup warning without its values.

Entries use exact `hostname:port` (one port), `IPv4[/CIDR]:port[-port]`, or
`[IPv6[/CIDR]]:port[-port]`, for example
`n8n:5678,192.168.1.0/24:8080,[fd12:3456::/64]:8443-8444`. Hostnames are ASCII DNS labels,
case-insensitive, with no trailing dot or wildcard. Ports are explicit decimal values
1–65535 without leading zeros; ranges are inclusive and ascending. CIDRs must use their
network base. Only RFC1918 IPv4, IPv4 loopback, IPv6 unique-local and IPv6 loopback addresses
are eligible. Public addresses, unspecified/broad ranges such as `0.0.0.0/0` or `[::/0]`,
link-local addresses (including the entire `169.254.0.0/16`, which contains the
`169.254.169.254` metadata endpoint), Alibaba's `100.100.100.200`, AWS's entire reserved
service range `fd00:ec2::/32` (including metadata at `fd00:ec2::254`), GCP metadata at
`fd20:ce::254` and OCI metadata at `fd00:c1::a9fe:a9fe` are forbidden even if listed.
Any CIDR overlapping a refused range or containing one of those endpoints is refused at
startup; the same addresses are refused in DNS answers at delivery. IPv4-mapped IPv6
(`::ffff:0:0/96`) and NAT64 prefixes `64:ff9b::/96` and `64:ff9b:1::/48` are ineligible too.
Invalid settings prevent startup, including when event capture is disabled.

Matching destinations may use HTTP or HTTPS, explicit nonstandard ports, dotless hostnames
and IP literals. The effective URL port must match: omitted HTTP/HTTPS ports are 80/443,
which still need explicit entries. At delivery every DNS answer must satisfy the same
entry: a hostname entry matches only that exact hostname and port and requires all answers
to be eligible private/loopback addresses; an IP/CIDR entry requires all answers inside
that IP/network at an allowed port. A hostname may be saved under a CIDR's matching port
without resolving it, but delivery remains blocked until all its addresses fit the CIDR.
Answers mixing eligible and ineligible addresses are refused. Every retry resolves again;
private exceptions require the current answers to fit one entry, never a union of entries.
An exact hostname entry binds that host and port to private addresses, so a later change
to public DNS is refused even for an otherwise public-style HTTPS URL. Unrelated ordinary
public HTTPS URLs retain the public-only delivery path alongside the private allowlist.
HTTP uses the same HMAC headers, without transport encryption.
Credentials, fragments, redirects, proxy environment variables, timeouts and response-body
handling retain the restrictions below.

Set the allowlist identically on all web and worker processes and recreate both after
changes. The current policy is checked again before each actual send, including queued
events captured under an older policy. Trust entries narrowly: organization administrators
can choose any URL path on an allowed host and port. An IP/CIDR entry also permits every
virtual host whose DNS answers fit that range: the organization administrator chooses the
URL hostname and therefore the HTTP Host header. An internal reverse proxy that routes by
Host can expose multiple services through one allowed address. Delivery records expose
`httpStatus` (stored as `http_status`), revealing whether an allowed internal destination
responded and its HTTP status; this visibility is inherent to allowing that destination.
See the
[same-network n8n Compose example](/docs/self-hosting#private-webhook-receivers).

## Payload and signatures

The request is `POST`, `Content-Type: application/json`, `User-Agent: Hourmere-Webhooks/1`.
The JSON is an immutable snapshot captured inside the booking's transaction:

```json
{
  "id": "event UUID",
  "type": "booking.rescheduled",
  "occurredAt": "2026-11-01T12:00:00Z",
  "data": {
    "bookingId": "new booking UUID",
    "organizationId": "organization UUID",
    "eventTypeId": "event type UUID or null",
    "start": "2026-11-05T10:00:00.000Z",
    "end": "2026-11-05T10:30:00.000Z",
    "status": "confirmed",
    "source": "web",
    "rescheduledFromId": "previous booking UUID or null",
    "seriesId": "series UUID or null",
    "seriesOrdinal": 2
  }
}
```

The `booking.created`, `booking.rescheduled`, `booking.cancelled`,
`booking.reschedule_requested` and `booking.reschedule_request_expired` events include
`data.seriesId` and `data.seriesOrdinal`. The ordinal is the booking's one-based position in
the series and stays the same across reschedules. Both fields are null for ordinary
bookings. Bulk cancellation emits one `booking.cancelled` event per affected occurrence.
Previously captured snapshots may omit these fields.

中文：预约创建、改期、取消、请求改期和改期请求过期事件包含
`data.seriesId` 和从 1 开始的 `data.seriesOrdinal`，改期后场次序号保持不变。
普通预约的两个字段均为 null。批量取消时，每个受影响的场次各触发一次
`booking.cancelled` 事件。此前保存的快照可能没有这两个字段。

For `booking.attendee_no_show_changed`, `data` omits the series fields and adds
`attendeeId`, `noShowMarkedAt` and `noShowMarkedBy`. Unmarking sets both marker fields to null. Each
actual transition has a new event ID; repeating the same state emits no event. The event uses the same
envelope, `v1` signature and headers as every other event, so one verifier handles all of them.
See [no-shows](/docs/no-shows).

The `workflow.executed` payload carries the bounded booking projection, including
`data.bookingId` (a required UUID), `data.start`, `data.end` and `data.status`. It adds
`data.workflowId`, `data.workflowRevision`, `data.trigger` and `data.workflowRunId` (stable
across delivery attempts). Team workflow deliveries omit `data.source` and
`data.rescheduledFromId`. `data.requestId` is reserved for request events. Workflow
deliveries are unavailable while workflows are off.

A `booking.created` workflow on a recurring series uses its first occurrence and adds
`data.seriesId` and `data.occurrenceCount`. The count is the number of dates booked at
series creation. 中文：周期预约的创建工作流以第一场为准，并包含系列 ID 和创建时的场次数。

Treat `Webhook.events` and `WebhookDelivery.eventType` in list responses as open enums.
The request, attendance and workflow kinds are additive. Ignore unknown event types and
update closed validators when upgrading. Subscribe explicitly to receive a new kind.

Only these bounded identifiers, timestamps and status/source values are included. Invitee
and host names/emails, attendee contact details, answers, locations, management capabilities, API keys and
OAuth credentials are absent. A reschedule emits one event for the new booking, with its
predecessor ID; it does not emit a second cancellation event for the old booking. A later
cancellation has its own snapshot. Old events are still delivered even when a newer state
exists: receivers must reconcile by event time/booking chain rather than arrival order.

| Header | Meaning |
|---|---|
| `Webhook-Id` | Stable delivery UUID; deduplicate using this ID |
| `Webhook-Event-Id` | Stable event UUID shared by subscribed endpoints for this change |
| `Webhook-Timestamp` | Unix seconds at this actual delivery attempt |
| `Webhook-Signature` | One or more comma-separated `v1=` entries with lowercase hex HMAC-SHA256 digests |

Each retry refreshes the timestamp and signatures while keeping the IDs and body unchanged.
Store successful delivery IDs durably for at least the thirty-day delivery lifetime and
return a 2xx acknowledgement for an already processed ID.

### Upgrade a single-signature receiver

If your verifier compares the whole `Webhook-Signature` header to one expected `v1=`
value, deploy a verifier that accepts a list before choosing a grace period.

1. Split the header on commas and trim each entry. Reject headers with more than eight
   entries, counting empty or malformed ones. Keep `v1=` entries with exactly 64 lowercase
   hex digits and reject the entire header if any such digest repeats.
2. Check `Webhook-Timestamp` against the receiver's established tolerance using a
   synchronized clock. Five minutes is the recommended window for direct receivers.
   Compute the HMAC-SHA256 using the entire UTF-8 signing secret (including `whsec_`)
   as the key and `<Webhook-Timestamp>.<exact raw request body>` as the message.
3. Compare decoded digests in constant time. Accept if any eligible entry matches a
   configured secret, regardless of position. Verify before parsing or acting on the
   body. Test the current single-signature header and a two-entry header where your
   configured secret matches the second entry.

**中文**

如果现有接收端将整个 `Webhook-Signature` 标头与单个 `v1=` 值比较，请在启用宽限期前改为支持签名列表。

1. 按逗号拆分并去除每项首尾的空白。最多允许 8 项，空项和格式错误的项也计入。只保留 `v1=` 后紧跟
   64 位小写十六进制字符的项。如果其中有重复摘要，拒绝整个标头。
2. 使用同步的时钟检查 `Webhook-Timestamp`，沿用接收端的现有容差。直连接收端建议使用 5 分钟。
   用完整的 UTF-8 签名密钥（含 `whsec_`），对时间戳、英文句点和原始请求体计算 HMAC-SHA256。
3. 以恒定时间比较解码后的摘要。任一项与配置密钥计算出的摘要匹配即可通过，无需依赖签名的位置。
   请在解析或处理请求体之前完成验签。测试当前的单签名标头，以及配置密钥匹配第二项的双签名标头。

### Node.js verification example

Pass the raw request body as a `Buffer`, the two raw header values, and your configured signing secret.

```js
const { createHmac, timingSafeEqual } = require('node:crypto')

function verifyWebhookSignature(rawBody, timestamp, signatureHeader, secret, now = Date.now()) {
  if (
    typeof timestamp !== 'string' ||
    !/^\d{1,12}$/.test(timestamp) ||
    Math.abs(now / 1000 - Number(timestamp)) > 300 ||
    typeof signatureHeader !== 'string'
  ) return false

  const entries = signatureHeader.split(',', 9)
  if (entries.length > 8) return false
  const candidates = entries
    .map((entry) => entry.trim())
    .filter((entry) => /^v1=[0-9a-f]{64}$/.test(entry))
  if (new Set(candidates).size !== candidates.length) return false

  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest()
  return candidates.some((entry) =>
    timingSafeEqual(expected, Buffer.from(entry.slice(3), 'hex')),
  )
}
```

## Rotate a signing secret

REST, MCP and CLI accept `gracePeriodHours` as an integer from 0 through 168 in the optional
REST JSON body or MCP/CLI input. Omit it or pass `0` to switch immediately and send only
one signature. For receivers that still require a single signature, use that setting or
choose **Switch immediately (0 hours)** in Settings. Install the new secret at the receiver promptly.
REST, MCP and CLI return the one-time new `secret` and `graceEndsAt` in UTC. For an immediate
switch, `graceEndsAt` is the time of rotation.

1. Before choosing a grace period, [upgrade the verifier](#upgrade-a-single-signature-receiver)
   on every receiver that requires a single signature, including older n8n and Zapier integrations.
2. Choose the 24-hour grace option in Settings or pass a positive `gracePeriodHours`
   through REST, MCP or the CLI. `graceEndsAt` gives the expiry.
3. Store the new secret privately and switch the receiver to it before `graceEndsAt`.
   During grace the header is `v1=<new-digest>,v1=<previous-digest>`, so a receiver that
   still has the previous secret can continue verifying until it switches. Keep the result
   out of logs. If the rotate response is lost, prepare the receiver for another rotation.
4. Confirm every receiver can verify a delivery with the new key alone, then remove the
   previous key from the receivers. To end grace early, call
   `POST /api/v1/webhooks/{id}/end-secret-grace`, the MCP tool `end_webhook_secret_grace` with
   `{ id }`, or `hourmere webhooks end-secret-grace --input FILE` with `{ "id": "WEBHOOK_UUID" }`
   in the file. The call waits for any in-flight attempt on the endpoint, then deletes the
   previous secret. Subsequent attempts use only the current secret. Repeating the end
   action on the same endpoint succeeds.

At the exact grace expiry, newly started attempts sign only with the current secret.
That applies to retries of deliveries created earlier. An in-flight attempt admitted
before expiry may finish with both signatures. The worker removes the previous encrypted
secret on an expired delivery or in its every-minute cleanup. Rotating again during grace
keeps only the secret that was current immediately before the latest rotation. Coordinate
rotations one at a time to avoid dropping a key that a receiver still uses. Slack destinations
continue to send without signatures.

**中文**

选择宽限期前，请先[升级所有接收端](#upgrade-a-single-signature-receiver)。控制台默认提供 24 小时宽限期，
也可立即切换。REST、MCP 和 CLI 接受 0 至 168 的整数小时数。省略或指定 0 均立即切换并保持单签名。
轮换仅在本次响应中返回新密钥及 `graceEndsAt`。宽限期内，标头为 `v1=<新摘要>,v1=<旧摘要>`，
仍使用旧密钥的接收端可以继续验签。请在截止前切换到新密钥，并确认所有接收端仅使用新密钥即可验签。
之后可从接收端移除旧密钥。如需提前结束宽限期，可调用 `POST /api/v1/webhooks/{id}/end-secret-grace`、
向 MCP 工具 `end_webhook_secret_grace` 传入 `{ id }`，或运行 `hourmere webhooks end-secret-grace --input FILE`
并在文件中提供 `{ "id": "WEBHOOK_UUID" }`。操作会等待该端点正在进行的投递尝试完成，然后删除旧密钥。
宽限期结束或届满后，新开始的投递及重试仅使用当前密钥。

## Delivery and operational limits

Capture and pg-boss enqueue commit or roll back with the booking; the queue contains only
the delivery ID. Create retries with the same successful idempotency key do not capture a
second event. There is no exactly-once guarantee: if the receiver accepts and Hourmere
crashes before recording success, the next attempt can repeat the same delivery ID. A 2xx
response header acknowledges delivery; the response body is immediately discarded. Every
other HTTP status, DNS/TLS error or unavailable signing secret is retried up to twelve
times after the first attempt, starting at one minute, doubling with jitter to an hour.
The budget includes interrupted attempts (shutdown, a killed worker or an expired job),
including attempts whose send outcome is unknown. After thirteen total attempts, the
delivery is failed. A surviving retry uses pg-boss's attempt number to include runs lost
before the delivery transaction committed. Graceful shutdown records `interrupted` and
consumes an attempt before retrying unless a valid 2xx acknowledgement arrived: that
delivery remains successful even when shutdown raced the response. Shutdown also takes
precedence over a signing-secret decryption failure: it records `interrupted`, sends
nothing and consumes the attempt. A later attempt without shutdown records
`secret_unavailable` if the key is still unavailable; restoring the key allows recovery
within the remaining retry budget. Every fifteen minutes, cleanup also marks up to 1000
pending deliveries without a created, retrying or active
pg-boss job as failed with
`job_missing`; retained job metadata supplies any missing attempt count. If the job was
already deleted, only known attempts can be reported. Active jobs remain pending until
pg-boss expires/retries or terminates them. Cleanup reads retained `webhook-delivery` jobs
once, keeps only singleton keys belonging to pending deliveries, and groups their live
state and maximum attempt count together. It reuses that materialized history when
selecting and locking up to 1000 orphaned deliveries. There is no job-age or queue-policy
cutoff: an old live job still protects its delivery, and all retained attempts for that
delivery count. The scan still grows with retained jobs; filtering pending keys bounds the
history aggregation, not the number of retained rows PostgreSQL may need to read. No
application indexes are added to pg-boss's schema. Each dispatch has a ten-second
database-work budget within its thirty-second job lease; each reconciliation/retention
statement is limited to five seconds, with at most one second waiting for locks. A canceled
or lock-unavailable batch rolls back and stays eligible for the next scheduled run.
PostgreSQL `57014` means query cancellation, including statement timeout and manual
cancellation; `55P03` means lock unavailable, including lock timeout. Each deferred batch
with either code emits one structured warning with `event: "webhook_cleanup_deferred"`,
`phase: "reconciliation"` or `"retention"`, and `code`. Only those fixed phase values and
recognized SQLSTATE codes are logged; the warning contains no query, error text, delivery
payload or credentials. Other database errors fail the cleanup job. Repeated warnings
indicate cleanup is making insufficient progress and needs investigation.
Row locks skip deliveries already being acknowledged or reconciled by another worker.
There is no manual replay endpoint.

Two delivery jobs run concurrently per worker. Each attempt has one ten-second deadline
covering DNS, TCP/TLS and response headers, and a 16 KiB response-header limit. The transport
validates **all** DNS candidates against the public-only default or one matching private
allowlist entry and refuses the whole answer if any candidate is outside that policy.
It pins a validated IP to the socket while preserving the original
hostname for TLS certificate verification, SNI and Host. Connections are not reused;
redirects, proxy environment variables and cookies are not followed. Response bodies,
signature values, destination queries and network error text are never recorded in
delivery status or thrown job errors. Ordinary outbound network policy should still limit
the process to its intended destinations.

Configuration mutations lock the acting user, then organization, then endpoint, and finally
lock/recheck the current owner/admin membership. These locks remain through commit:
demotion/removal already committed while waiting for an organization/endpoint is refused;
once membership is locked, revocation waits for the authorized mutation. Email
unverification similarly serializes through the user lock. The parent-first order also
allows organization/user deletion cascades to complete without an inverse lock order.
Cookie-session writes first take the shared organization-context fence and recheck the
live session under a row lock after waiting for those parents and endpoint. Native space
switches cannot overtake an authorized write; a changed or expired session cannot commit
using stale resolver context.

An already-started attempt holds the endpoint's share lock until it acknowledges or fails.
Pause, subscription changes, rotation, ending grace and deletion wait for that attempt to
finish before they return. Subsequent queued attempts use the current subscription, endpoint
state and eligible signing secrets. Paused, unsubscribed or globally disabled deliveries are permanently
skipped; enabling again does not revive them. Deletion removes all delivery rows, and old
ID-only jobs safely skip.

Delivery history returns `{ data, nextAfter }`. Each page contains up to fifty rows
from the last thirty days, newest first. Start without `after`, then pass `nextAfter`
as `after` until it is null. REST takes `after` in the query, and MCP/CLI take `{ id, after? }`
as JSON input. The metadata includes IDs, event type, booking ID, status, attempts, HTTP
status, a safe error code and timestamps. Payloads, headers, signatures and secrets are omitted.
中文：投递历史每页最多 50 条，仅包含最近 30 天的元数据。将 `nextAfter` 作为 `after`
请求下一页，直至其为 null。正文、请求头、签名及密钥均不返回。

A worker cleanup runs every fifteen minutes and
removes up to 1000 expired snapshots/metadata records per pass; a backlog needs more passes.
Delivery also skips snapshots older than thirty days. Existing ID-only pg-boss records
expire separately. Deleting a booking, organization or endpoint cascades its snapshots.

### Reconciliation performance at scale

Reconciliation still scales with retained job history and **all pending delivery keys**,
even though it updates at most 1000 orphans. The pending-delivery index does not guarantee
a particular join or scan. At a large pending backlog, PostgreSQL can hash the retained job
table in multiple batches and spill to temporary files. A zero-temp plan at a small backlog
does not establish a zero-temp bound for production.

The following local measurements used PostgreSQL **18.6**, aarch64 Alpine, `work_mem=4MB`,
and **1,000,000 total pg-boss jobs** in each disposable database. Every group of eight
pending deliveries covers missing, terminal, never-started, multiple-history, created,
delayed-retry and active jobs; old live jobs and old attempts remain authoritative. All
matching jobs belong to the webhook queue. In the mixed layout, 60% of unrelated jobs
belong to that queue and the rest to four other queues; the webhook layout puts every job
in it. There are 625 eligible orphans at 1000 pending, and each larger fixture processes
exactly 1000. Every measured query verifies the exact delivery IDs, statuses and attempt
counts, then rolls back to the same input.

Times below are median **EXPLAIN query round-trip wall milliseconds**, after one warmup
and five measured samples per variant in alternating order. They include
`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` overhead, but exclude transaction setup, result
verification, rollback and the separate retention phase. Temp read/write values are the
root plan's block totals, not sums of inclusive child counters; ranges show the minimum
and maximum across samples. These observations depend on hardware, cache, statistics and PostgreSQL
settings, and are not timing assertions or a dispatch-latency guarantee.

| Pending deliveries | Layout | Current wall ms | Current temp read/write blocks |
| ---: | --- | ---: | ---: |
| 1,000 | mixed | 130.683 | 0 / 0 |
| 50,000 | mixed | 287.583 | 0 / 0 |
| 200,000 | mixed | 733.770 | 11,433 / 14,547 |
| 1,000 | webhook | 175.217 | 0 / 0 |
| 50,000 | webhook | 349.443 | 0–468 / 0–468 |
| 200,000 | webhook | 833.583 | 14,354 / 18,062 |

Only two alternative query shapes were evaluated: the pre-#41 query (`NOT EXISTS` for
live jobs, then aggregate attempts for the selected orphan batch), and the current query
with `job_history AS NOT MATERIALIZED` so the planner may inline it. Each cell below lists
wall milliseconds followed by temp read/write blocks.

| Pending deliveries | Layout | Pre-#41 `NOT EXISTS`: ms; temp R/W | Inline history: ms; temp R/W |
| ---: | --- | ---: | ---: |
| 1,000 | mixed | 342.012; 4,620 / 4,620 | 132.583; 0 / 0 |
| 50,000 | mixed | 383.949; 4,761 / 4,761 | 280.291; 0 / 0 |
| 200,000 | mixed | 480.728; 6,050 / 6,061 | 689.387; 11,433 / 13,394 |
| 1,000 | webhook | 456.038; 8,246 / 8,246 | 174.353; 0 / 0 |
| 50,000 | webhook | 495.281; 8,237 / 8,237 | 342.373; 0–468 / 0–468 |
| 200,000 | webhook | 584.691; 9,609 / 9,620 | 782.470; 14,354 / 16,909 |

The production query is unchanged. The pre-#41 shape is slower at the smaller backlogs;
inlining also increases the 1000-pending mixed median. Neither alternative meets the
requirement to reduce temp usage without becoming slower at any of the three pending
scales. The small inline timing difference is not evidence of a reliable improvement.
At 200,000 pending in the mixed fixture, the current retained-job hash uses 16 batches;
inlining retains that hash and only reduces some materialization writes. Larger backlogs
can therefore still need temporary disk space and can reach the five-second statement
deadline. Repeated `webhook_cleanup_deferred` warnings indicate insufficient progress;
inspect pending count, retained queue size and the actual plan when sizing the installation.
At 50,000 pending in the webhook layout, both current and inline plans varied between no
temp use and 468 read/write blocks, illustrating why tests must not require one exact plan.

Reproduce on disposable PostgreSQL 18 databases with the database-creation account:

```sh
DATABASE_URL=postgres://hourmere:hourmere@localhost:5432/postgres \
  node scripts/webhook-reconciliation-benchmark.ts --mode=compare --jobs=1000000 \
  --pending=1000,50000,200000 --layouts=mixed,webhook --samples=5 \
  --output=/tmp/webhook-reconciliation-scale.json
```

The URL is used only by the test helper to create/drop isolated databases; fixture and
measurement queries use those databases. The script requires PostgreSQL 18, records the
server version/settings, row distribution, individual wall/execution timings and complete
plans, stops its pools and logs each database drop. It adds no indexes to pg-boss. The local
server allowed 300 connections, but the benchmark uses one reusable app pool (maximum 10)
and one pg-boss connection; CI retains PostgreSQL's default `max_connections=100`.

Local tests use synthetic identities, disposable PostgreSQL databases and isolated network
fixtures. They do not grant access to, or deliver events to, a real external receiver.
