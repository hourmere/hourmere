---
title: API conventions
description: Versioning, authentication, validation, errors and booking semantics for the REST API.
---

Rules for the product API under `/api/v1`. Agents depend on it for years, so changes are
additive within a version. The OpenAPI document is served at `/api/v1/openapi.json`.

## Public branding

Public host and event-type responses, one-time link event metadata and invitee managed
bookings include optional `branding` with `name`, nullable `primaryColor` and nullable
`logoUrl`. The legacy nullable `logoDataUrl` field remains present as null. Clients should
use `logoUrl`, a same-origin path containing the organization ID and SHA-256 hash of the
normalized PNG bytes, instead of expecting inline bytes. Omission retains the default
theme. Validate colours and derive accessible theme roles rather than use the raw primary
colour for all text.

`GET /api/v1/public/branding/{organizationId}/logo/{hash}` is public and serves bounded
PNG bytes with immutable cache headers. Lookup requires the organization's current logo
and the content hash to match. Unknown hashes and hashes belonging only to another
organization receive the same unavailable response. The protected administrative image
endpoint remains unchanged in authorization; knowing a hash grants no administrative access.

The resource's owning personal or team organization determines the brand, independently
of the viewer's current workspace. Host event summaries add optional `branding` and
`organizationName` (team only), so each card can match its booking page. An unbranded team
card uses the default palette rather than inheriting the personal home page's palette.
See [branding](/docs/branding) for size limits, caching and email compatibility.

## Attendance API compatibility

### Webhook event compatibility

`Webhook.events` and `WebhookDelivery.eventType` are open response enums within `/api/v1`.
Additions include the reschedule-request events, `booking.attendee_no_show_changed` and
`workflow.executed`. Regenerate clients from the current OpenAPI document, update closed
validators and ignore unknown event types. New kinds require explicit subscription.
While workflows are off, attempts to add `workflow.executed` return
`404 workflows_disabled`. Keeping or removing an existing subscription is allowed.

### Booking activity no-show counts

`GET /api/v1/analytics/bookings` adds `noShows` to daily and total counts. MCP
`get_booking_activity` and CLI `booking-activity` return the same report and enforce
the same personal-owner or current team-owner/admin access, with `read` or `full`
API-key scope. Each currently marked attendee counts once on the scheduled start's
local date in the requested IANA time zone. Unmarking removes the count; cancelled
bookings and rescheduled predecessors are excluded. Guests and independent group
seats count individually. This is current state, so corrections change past days.
Clients must ignore unknown fields and treat an absent `noShows` on older servers
as unknown, not zero. See [booking activity](https://hourmere.com/docs/analytics)
for daylight-saving boundaries and retained-data limitations.

### Attendance access and team booking fields

Actual booking hosts may read attendees and mark or unmark no-shows. Team owners/admins
who do not host the booking may do so only through a browser session. API keys of any
scope and MCP OAuth have host-only access in the current organization, including REST
`GET /api/v1/bookings/{id}/attendees`, the marking endpoint, MCP attendance tools and CLI
attendance commands. Non-host bookings return the same `booking_not_found` response as
missing bookings, without revealing whether they exist.

The team booking list/detail whitelist adds `canManageNoShow` and attendee `id`,
`noShowMarkedAt` and `noShowMarkedBy` to the existing team booking fields. The marker
fields are nullable; each attendee ID identifies its own row even if multiple attendees
share an email address.
Clients must tolerate absent additive fields from older servers. These fields remain
private and are absent from public and invitee-management responses.

### Calendar reply visibility

`GET /api/v1/bookings/{id}` returns `attendees[].calendarReply` for each attendee. When
calendar replies are enabled and the caller currently hosts the eligible invitation
revision, the response also includes `calendarRepliesEnabled: true`. An attendee with a
recorded response returns `{ status, repliedAt }`, with `accepted`, `declined`, or
`tentative` and the trusted receipt time in UTC. The field is `null` while the feature is off,
when a revision is unavailable, or when no response is recorded. These fields appear
only on the host REST detail, which supports the host dashboard.

中文：当前主持人可在适用的预约详情中查看每位参与者的日历回复状态和可信接收时间。功能关闭、
邀请版本不适用或尚无回复时，`calendarReply` 为 `null`。回复状态和预约状态各自独立。

## CSV booking export

`GET /api/v1/bookings/export.csv` adds an authenticated UTF-8 CSV download. Personal
owners can export their own bookings; API keys need `read` or `full` scope. Team
exports require a browser session and current owner/admin membership, and retain the
existing team-admin booking data boundary (including no custom answers or free-text titles). Errors before
streaming use the ordinary JSON error envelope; an interrupted stream must be discarded.
See [CSV booking export](/docs/booking-export) for columns, limits, privacy and MCP/CLI.

## Open-time snippet generation

`POST /api/v1/open-time-snippets` reads current availability and returns direct links with
plain-text and HTML snippets. It is explicitly classified for `read`, `bookings` and `full`
API keys: it creates no booking, reserved time or one-time capability and changes no
configuration. Personal-owner or team-owner/admin permission is still required.
`SLOT_SNIPPETS_ENABLED` gates generation as it gates the admin picker; hidden active
events remain eligible. The [agent guide](/docs/open-time-snippets#request-and-response-reference)
defines its input, response, 31-elapsed-day maximum, defaults, and known limitations.

## Imported local bookings

Protected booking reads may return `source: "import"` and
`managementPolicy: "local_only_read_only"`. These local busy records remain managed in the
original system. Host cancellation, rescheduling and provider retries return the stable
`imported_booking_read_only` conflict. Private management capabilities are unavailable,
including stale receipts; no new manage link or ICS can be issued. The local import CLI
is documented in the [repository operator guide](https://github.com/hourmere/hourmere/blob/main/docs/calcom-import.md);
it adds no network import endpoint.

### Paid booking additions

Authenticated event-type settings add optional write field `payment`, containing one
lower-case `currency` and a `prices` array of `{durationMinutes, amountMinor}`, or `null`
to clear prices. Omission keeps saved prices on update. The response adds `payment` and
`paymentAvailability`. Public instance discovery exposes `eventTypePaymentAvailability`.
Clients must tolerate absent fields from older servers and display unknown availability
values neutrally. MCP and CLI accept the same payment settings. Existing ownership, team
and key-scope rules apply. Valid pricing requires an eligible personal event and verified
Stripe test-mode configuration with the operator switch on.

Public Checkout starts with a random idempotency key and the invitee's displayed price.
Status and release use the private capability from checkout creation. Payment and refund
states can gain new values. Booking details read by a host or by invitee manage token add
optional `payment`, with the original amount, currency and refund state. Only a host read
includes the Stripe Dashboard link. [Paid bookings](/docs/payments).

### Event-type recurrence

`POST /api/v1/event-types` and `PATCH /api/v1/event-types/{id}` accept an optional
`recurrence` object with an explicit IANA `timeZone`, a nonempty list of distinct
`allowedPatterns` drawn from `weekly`, `fortnightly` and `monthly_weekday`, and a
`maxOccurrences` integer from 2 to 12 (default 12). Recurrence defaults to `null`.
On update, omission keeps the saved value and `null` clears it. The personal owner
or a team owner/admin can write within the current organization. API keys need `full`
scope and session writes retain the expected-organization check.

Authenticated event-type responses include the saved `recurrence` or `null`.
`GET /api/v1/instance` returns the effective `recurringBookingsEnabled` setting,
which defaults to `false`. While admission is off, a changed non-null recurrence
returns `400 recurrence_not_supported` with `field: "recurrence"`. Resending the
saved configuration, clearing it and editing other fields are allowed.

`GET /api/v1/public/{handle}/{slug}` and `GET /api/v1/public/teams/{handle}/{slug}`
omit `recurrence` while admission is off or the event has no supported configuration.
When present, it contains only `timeZone`, `allowedPatterns` and `maxOccurrences`.
MCP `find_available_slots` and CLI `slots` use the same public metadata in `eventType`.
One-time links omit `recurrence`.

### Preview recurring bookings

POST to `/api/v1/public/{handle}/{slug}/series-preview` for a personal link
or `/api/v1/public/teams/{handle}/{slug}/series-preview` for a team link.
Both are booking reads. You can call them anonymously or supply a valid `read`,
`bookings` or `full` bearer key. A supplied invalid bearer returns 401.
Preview shares the slot request limit with ordinary availability. An unlisted
event can be previewed through its direct booking link. Team handles retain
their exact case. Inactive or missing events return 404 when preview is enabled.

Send `firstLocalStart` with a numeric UTC offset valid in the event's saved zone
(for example `2027-02-02T09:00:00-05:00`), a `rule` with `pattern` and `count`,
and optionally `durationMinutes`. Only `monthly_weekday` takes `ordinal`
(1–4 or `"last"`) and ISO `weekday` (1–7). The event settings bound the
pattern and count. Omit the duration to use the event's default.

A 200 response includes the normalized rule, duration, governing time zone,
opaque event revision, check time and every requested occurrence in order.
Each occurrence has `available`, its local start, UTC endpoints and offset.
A daylight-saving gap has null endpoints and offset. Treat `reason` and
`seriesReason` as open strings and use `canBook` for whole-series availability.
Preview places no holds and returns no host or calendar details.

A valid preview request returns 400 `recurrence_not_supported` while recurring
booking is off. A malformed request object returns 400 `invalid_request`. Invalid
rule values, offsets or horizons return 400 `invalid_recurrence`. An unoffered length
returns 400 `invalid_duration`. Unknown calendar readiness
returns 409 `calendar_sync_unavailable`. A check that cannot complete safely
(e.g. it exceeds the availability work budget) returns 503 `series_check_unavailable`.

中文：两条预览 POST 都按预约读取授权，可匿名访问，提供的 Bearer 密钥必须有效。
预览使用活动时区，按顺序返回全部日期和可用状态，不保留时段。周期预约关闭时返回
400 `recurrence_not_supported`。日历状态无法确认时返回
409 `calendar_sync_unavailable`。

### Create recurring bookings

POST to `/api/v1/public/{handle}/{slug}/booking-series` for a personal link or
`/api/v1/public/teams/{handle}/{slug}/booking-series` for a team link. Both accept
anonymous requests and validate any supplied bearer. Use a `bookings` or `full`
API key to authenticate the request. An invalid key returns 401 and a `read` key returns 403.

Send the ordinary invitee details, the same `firstLocalStart`, `rule` and duration
choice as the preview request, and the full preview response as `expectedPreview`.
Provide a fresh random `Idempotency-Key` of 1–255 printable ASCII characters for a
new request.
The server compares the event revision, zone, normalized rule, duration and all
ordered occurrence dates and offsets. It checks current availability independently.
Fields such as `checkedAt` and `available` may change without invalidating the preview.

A 201 response contains the series ID, ordered occurrences with their booking IDs
and status, and the private series `manageToken` for the booker. If the response is
lost, replay with the same key and inputs. Exact replays return 200 with the original
series, current occurrence bookings and `manageToken: null`. Both responses exclude
guest and individual booking tokens. Keep the first response private.

| Status | Error code | Meaning |
| --- | --- | --- |
| 400 | `recurrence_not_supported` | Recurring booking admission is off on the instance, or the event does not support the requested series. An exact replay can still succeed while admission is off. |
| 400 | `invalid_recurrence` | An invalid rule, count, offset or horizon. |
| 400 | `invalid_idempotency_key` | The request key is missing or invalid. |
| 409 | `series_changed` | Event settings or the submitted dates differ from the current expansion. Get a new preview. |
| 409 | `series_unavailable` | At least one occurrence or the series could not be booked. The request creates no bookings or confirmation mail. |
| 409 | `idempotency_key_reused` | The key was used with different input. |
| 409 | `calendar_sync_unavailable` | Cached calendar data cannot establish availability. |
| 429 | `rate_limited` | The public booking limit or the series admission cap was reached. See `Retry-After`. |
| 503 | `series_check_unavailable` | The availability check could not safely finish or the server could not verify anonymous admission. |

Each submission uses one request from the public booking limit shared with ordinary
booking. Only newly committed series count toward the cap of two per rolling hour
per actor and event. REST uses the supplied API key or the existing rate-limit
address key for anonymous requests. MCP uses the API key or OAuth consent. Replays
and conflicts leave the admission cap unchanged.

中文：两条创建 POST 可匿名调用，提供密钥时须为 `bookings` 或 `full`。使用随机
`Idempotency-Key`，随请求提交预约人信息和完整的 `expectedPreview`。
首次成功返回 201 和预约人的私密系列令牌。使用相同输入和密钥重放返回 200，
其中 `manageToken` 为 `null`。所有场次必须一次性预约成功，失败时不会创建预约或排入确认邮件。
每次提交占一次公开预约请求额度。每个调用者对同一活动一小时内最多成功创建两个系列，
冲突和重放不占创建配额。实例关闭周期预约时，新的请求返回 400 `recurrence_not_supported`。
若服务器无法完成可用性检查或验证匿名准入，则返回 503 `series_check_unavailable`。

### Read recurring bookings

- `GET /api/v1/booking-series` returns `{data, nextAfter}` for series with at least
  one current occurrence you host in the acting organization. Results are ordered by
  descending series ID. `limit` is 1–100 (default 50). Pass `nextAfter` as `after`
  to continue. `nextAfter: null` means there is no next page.
- `GET /api/v1/booking-series/{id}` returns the current occurrences you host.
- `GET /api/v1/booking-series/manage` accepts the booker’s or guest’s private
  `X-Series-Manage-Token` header. It returns occurrences the recipient may read,
  without attendee lists or answers. The response is `no-store`. This route shares
  the single-booking manage rate limit and returns `Retry-After` on 429.

All three operations accept `full`, `read` and `bookings` API keys. The manage route
can be called with the token alone. A supplied invalid bearer returns 401. The two
detail reads return `404 series_not_found` for a missing or inaccessible series or
capability. Existing series remain readable while admission is off. When no series
are visible, the list returns an empty page.

Detail includes `access` (`host`, `booker` or `guest`) and up to 12 `occurrences` by
ordinal. Each occurrence retains its ordinal after a move and reports the current
`bookingId`, start, end, status, `updatedSeparately` and `linkState` (`none`, `pending`,
`ready` or `failed`). Hosts and bookers get the current join URL in `location` for
a confirmed occurrence with a ready conference, including after it starts. Pending,
failed and cancelled occurrences carry no automatic join URL. Guests get only the
location kind for automatic Teams and `askInvitee` phone locations. Other permitted
join links remain visible to guests and failed links appear as `none`.

新系列准入关闭时，已有系列仍可读取。主持人可读取当前组织中自己主持的场次。
预约人和访客通过 `X-Series-Manage-Token` 读取自己有权查看的场次。详情提供每场
当前预约和会议链接状态。已确认且会议已就绪的场次，即使已经开始，主持人和预约人仍可读取
当前链接。访客对自动 Teams 会议和向预约人收集号码的电话场次只可读取地点类型，仍可读取
其他允许的入会链接，链接失败时状态显示为 `none`。

#### Read one occurrence with a series capability

For occurrence 2, send `GET /api/v1/bookings/manage?ordinal=2` with the private
`X-Series-Manage-Token` header. The ordinal follows the current booking after a move.
The primary booker uses the same header and ordinal on `GET /api/v1/bookings/manage/slots`, with `start`
and `end` at most 62 days apart. Both reads use their ordinary per-address rate limits.
Send the capability only in its header. A single-booking link uses `X-Manage-Token`.

Supplying both headers returns `400 invalid_request`. A missing or unknown capability
or an invalid, missing or inaccessible series ordinal returns `404 booking_not_found`.
The detail response includes the selected occurrence’s `linkState` and `location`
under the same recipient policy as series detail. A guest sees only their own attendee
record, with empty answers. A guest requesting slots receives `404 booking_not_found`.

要读取第 2 场，在 `X-Series-Manage-Token` 请求头中传入私密令牌，并在查询中传入
`ordinal=2`。改期后仍使用原序号读取当前预约。可用时段接口还需要 `start` 和 `end`，
范围最多 62 天。同时传入两个令牌头会返回 `400 invalid_request`。缺少或无法识别令牌，
或系列序号缺失、无效或不可访问时，返回 `404 booking_not_found`。访客只能看到自己的
参会信息。访客查询可改期时段时会收到 `404 booking_not_found`。

### Reschedule one occurrence with a series capability

The primary booker sends `POST /api/v1/bookings/manage/reschedule` with the private
`X-Series-Manage-Token` header. The JSON body takes the new `start`, the immutable
numeric `ordinal`, and the latest decimal-string `expectedRevision` from series detail.
Omit `durationMinutes` to keep the booked length. For example, to move occurrence 2:

```json
{"ordinal": 2, "expectedRevision": "3", "start": "2027-03-09T11:00:00Z"}
```

Success returns the successor booking with `manageToken: null`, advances the series
revision once and sends the ordinary occurrence reschedule notification. The ordinary
invitee move limit, cutoff, availability checks and per-address manage rate limit apply.
Guest capabilities and missing or inaccessible members return `404 booking_not_found`.
A stale revision returns `409 series_changed`. When answering a pending host request,
send its `id` as `rescheduleRequestId`. Retry a lost response with the same request ID,
time, duration and original revision to recover the picked booking without sending another
notification. A changed pick, replaced request or expired request returns
`409 reschedule_request_changed`. Existing series support these moves while admission is off.

预约人通过 `X-Series-Manage-Token` 请求头改期，在请求体中传入场次序号 `ordinal`、
最新版本字符串 `expectedRevision` 和新时间 `start`。成功后该场次发送常规改期通知，
系列版本加一，返回的新预约中 `manageToken` 为 `null`。访客改期会收到
`404 booking_not_found`，版本过旧会收到 `409 series_changed`。回应主持人的改期请求时，
传入 `rescheduleRequestId`。响应丢失后，使用相同请求和原版本重试可取回已改期的预约；
更换所选时段、请求已替换或已过期时返回 `409 reschedule_request_changed`。

### Cancel one occurrence with a series capability

The primary booker sends `POST /api/v1/bookings/manage/cancel` with their private
`X-Series-Manage-Token` header. The JSON body requires the stable numeric `ordinal`
and the latest decimal-string `expectedRevision` from series detail. It also accepts
an optional `reason` and `rescheduleRequestId`.

```json
{"ordinal": 2, "expectedRevision": "3", "reason": "I cannot attend this occurrence."}
```

Success returns the cancelled booking and advances the series revision once. The
ordinary occurrence cancellation email, webhook, calendar updates and workflows apply
only to that booking, including when the ordinal follows a rescheduled successor.
The route shares the single-booking manage rate limit and works while admission is off.
Guest capabilities, unknown capabilities and inaccessible ordinals return
`404 booking_not_found`. Sending both manage headers returns `400 invalid_request`.
A stale revision returns `409 series_changed`, a passed cancellation deadline returns
`409 booking_cancel_deadline_passed`, and a started booking returns `409 booking_in_past`.

To answer a pending host request by cancelling, pass its ID as `rescheduleRequestId`.
After a lost response, retry with the same ID and original revision to recover the
cancelled booking without repeating delivery. A picked, replaced or expired request
returns `409 reschedule_request_changed`.

预约人通过 `X-Series-Manage-Token` 请求头取消单场预约，在请求体中传入固定场次序号
`ordinal` 和最新版本字符串 `expectedRevision`，也可填写 `reason`。成功后返回已取消的
预约，系列版本加一，仅该场触发常规取消通知。访客会收到 `404 booking_not_found`。
回应主持人的改期请求时传入 `rescheduleRequestId`。响应丢失后，可用同一请求 ID 和原版本
取回已取消的预约。请求已选定新时间、已替换或已过期时返回 `409 reschedule_request_changed`。

### Cancel recurring bookings

- Hosts send `POST /api/v1/booking-series/{id}/cancel` for a series in the acting
  organization. The caller must host every targeted occurrence.
- Primary bookers send `POST /api/v1/booking-series/manage/cancel` with the private
  `X-Series-Manage-Token` header. The capability alone is sufficient. Keep the
  token out of URLs and the request body. Guest capabilities are read-only.
  A missing, invalid or unauthorized capability returns `404 series_not_found`.

Both routes require a fresh random `Idempotency-Key` (1–255 visible ASCII
characters) and a JSON body with `scope` (`all` or `following`) and the latest
series revision as a string in `expectedRevision`. Include `fromOrdinal` only
for `following`. The immutable ordinal determines which occurrences follow,
even after a move. An optional `reason` accepts up to 1000 characters.

A successful response returns `seriesId`, the current `revision`, `replayed` and
the visible `affected` and `unchanged` occurrences. Each entry contains its stable
`id` and `ordinal`, current `bookingId`, times and status. Only confirmed
occurrences that have not started can be cancelled. An empty eligible set advances
the revision and sends no mail. Retry with identical input and key to recover the
saved affected IDs without another cancellation or notification. The original
revision still works for that replay. A new action at a stale revision returns
`409 series_changed`. A key reused with different inputs returns
`409 idempotency_key_reused`. If any selected upcoming occurrence has reached
the booker's cancellation deadline, the whole booker request returns
`409 booking_cancel_deadline_passed`. Hosts can cancel past that deadline.

API keys need `bookings` or `full` scope. The manage route validates any supplied
bearer, uses the ordinary manage rate limit and returns `Retry-After` on 429.
Cancellation remains available for existing series while admission is off. The
worker sends one cancellation summary per recipient subject to ordinary mail limits.
After delivering a summary, it sends a separate iMIP CANCEL for each eligible
calendar entry previously delivered to that recipient.

中文：主持人可取消当前组织内自己主持的系列。预约人通过请求头
`X-Series-Manage-Token` 取消，访客令牌只可读取。两个接口都需要新的随机
`Idempotency-Key` 和最新的字符串形式 `expectedRevision`。选择 `all` 取消全部未开始
的已确认场次，或用 `following` 和 `fromOrdinal` 按原始序号选择后续场次。
空操作推进版本并且不发邮件。用相同请求和密钥重试会返回已保存的取消记录，不会重复发送。
预约人选中的任一未开始场次已到取消截止时间时，整个请求失败。新系列准入关闭时仍可取消已有系列。

### Booking source compatibility

`Booking.source` adds `"import"` to the response values `"web"`, `"embed"`, `"api"`
and `"mcp"`. It identifies locally imported bookings, which remain managed in the
original system and carry `managementPolicy: "local_only_read_only"`. This is a
response enum expansion within `/api/v1`: clients with exhaustive source switches or
closed response validators must add `"import"` before reading imported bookings.
Regenerate clients from the current OpenAPI document; do not infer write permissions
from source attribution. Imported booking mutations return `imported_booking_read_only`.

### Booking series metadata

`Booking.series` is null for ordinary and imported bookings. A recurring booking returns
`{ id, ordinal, count }` with the series UUID, the stable 1-based occurrence number and the
original occurrence count. A reschedule keeps this metadata on both the predecessor and the
successor. The field appears in `GET /api/v1/bookings`, `GET /api/v1/bookings/{id}`,
`GET /api/v1/bookings/manage`, and responses that return a full booking, including
cancellation and nested create and reschedule results.

中文：普通预约和导入的预约返回 `series: null`。系列中的预约返回系列 ID、从 1 开始的
固定场次序号和原始场次数。改期前后的预约保留相同的系列信息。

## One-time link administration

One-time links use the authenticated event-type subresource
`/api/v1/event-types/{eventTypeId}/one-time-links`: POST creates, GET lists, and
`/{id}` supports GET and DELETE. Create/revoke require `bookings` or `full` API key scope; reads
allow `read` or `full`. Session writes use the existing expected-organization header.
Only creation returns a booking URL. List/get and revoke contain safe metadata without
the token or hash; revocation is idempotent and a used link stays used.
An optional creation `Idempotency-Key` prevents a second link for the same retained
request. There is no raw-response cache: an exact replay returns
`409 one_time_link_already_created`, and changed input returns
`409 idempotency_key_reused`. Read [one-time booking links](/docs/one-time-links) for
the complete privacy, lifecycle, retention and recovery contract.

## Booking participants and team status

Authenticated host booking reads may include additive `coHosts: [{ name }]` when other
saved hosts participate. This names the other actual booking hosts, excluding the caller,
without exposing their email addresses or identifiers. Single-host responses omit the
field. Public booking and management-token responses retain their existing fields.

Team administrator list items add read-only `isRescheduled`, so the web app can label a
cancelled reschedule predecessor **Rescheduled**. Its `status` remains `cancelled`, and
the existing status filters retain that meaning. No reschedule-chain identifier is added.

## Versioning

Organization branding adds `GET/PATCH /api/v1/branding`, binary
`POST /api/v1/branding/logo` and protected `GET /api/v1/branding/logo/{hash}`. PATCH
preserves omitted settings; null clears them. Reads require full/read API keys and
writes require full, together with personal ownership or a team owner/admin role.
Session writes require `X-Expected-Organization-Id`. See [branding](/docs/branding) for
the image envelope, content-hash references and automatic readable text selection.

- Product endpoints live under `/api/v1`. A breaking change means `/api/v2`, not an edit.
- Within a version, only additive changes: new endpoints, new optional request fields,
  new response fields. Clients must ignore fields they do not know.
- `/api/health` is operational and unversioned.
- `/api/auth/*` is [Better Auth](https://www.better-auth.com)'s own protocol (sign-in,
  sessions, organizations, API keys). It follows Better Auth's conventions, including its
  error shape (`{ "message", "code" }`), not the ones below.

  Team invitation writes at `POST /api/auth/organization/invite-member` require a current
  verified owner/admin, a same-origin session and `X-Expected-Organization-Id`. Only
  `member` may be invited (also the default when `role` is omitted). Ordinary retries by
  the original inviter preserve an unambiguous pending invitation's generation/outcome;
  another inviter receives `409 INVITATION_ALREADY_PENDING` and must reload.
  The additive `existing` boolean is false only for a newly created invitation and true
  when a pending invitation is retained, including explicit resend and replay. A repeated
  queued result therefore identifies the existing invitation instead of implying creation.
  Explicit resend additionally requires `resend: true`, `invitationId`,
  `expectedGeneration` (1–32) and a fresh UUID `requestId`. An identical request replays
  its current result; stale generations or ambiguous matches return 409
  `INVITATION_CONFLICT`. Resending an unexpired invitation retains its ID, email, role and inviter,
  and extends expiry from now by its original validity length. For an expired invitation,
  this same explicit action atomically cancels the old invitation and creates a new ID,
  with generation 1 and the acting administrator as inviter. The old link remains unusable;
  signup eligibility uses the new inviter. Creation applies the usual request budgets,
  active-duplicate check and team pending limit. The invite form uses the same creation
  policy and cancels expired rows for that address in its transaction. Neither path leaves
  a second stored-pending invitation. Accepted, canceled or rejected invitations cannot
  be resent. Each new generation records its authorizing administrator for sender authority
  checks and the mail's “invited by” name. An unexpired resend preserves its original
  inviter for signup policy. A replacement response returns the new ID and `existing: false`;
  clients must follow that ID when reading the final state. Exact resend replay applies
  to an unexpired invitation's retained ID; a replaced, canceled ID is not revived.

  The original inviter must still belong to the invitation's team. If they have left or
  been removed, explicit resend (including exact replay) and expired-row replacement return
  HTTP 409 `INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION` without renewing or replacing
  the invitation. A current owner/admin must use the invite form to create a fresh invitation
  in their own name, canceling any old unexpired pending invitation first.
  Demotion while retaining membership does not invalidate an invitation. The generation's
  authorizing administrator does not replace this original-inviter validity requirement.

  Resends wait 60 seconds after the later of the last explicit resend or worker update (`429 INVITATION_RESEND_COOLDOWN`,
  `retryAfterSeconds: 60`, `Retry-After: 60`); live sending leases return 409
  `INVITATION_DELIVERY_BUSY`, and generation 32 returns 409 `INVITATION_GENERATION_LIMIT`.
  Request budgets return fixed `429 INVITATION_RATE_LIMITED`; unauthorized management
  returns uniform `403 TEAM_MANAGEMENT_ACCESS_DENIED`. An authorized team admin inviting
  a current member receives `409 INVITATION_RECIPIENT_ALREADY_MEMBER`; accepting a legacy
  invitation while already a member receives the same refusal. Teams may retain at most
  100 pending, unexpired invitations (`409 INVITATION_PENDING_LIMIT`). Other admission
  responses do not distinguish an existing non-member account from a new address. The additive `delivery` summary contains
  `generation`, `state` and `attempts`; `queued` records intent, not successful delivery.
  A successful queued response waits for durable job enqueueing after admission commits,
  and never waits for SMTP. Queue failure or an unconfirmed exclusive conflict returns
  `503 INVITATION_DELIVERY_UNAVAILABLE`; the invitation and due queued intent remain saved.
  If an expired replacement has committed, this error includes its new `invitationId` so
  clients can read its current summary. A post-commit `409 INVITATION_INELIGIBLE` likewise
  includes that ID if acceptance or cancellation overtook dispatch. Read the returned ID
  before offering another action. If a lost response leaves the replacement ID unknown,
  reading the old canceled row cannot confirm whether a replacement was saved; review
  Pending invitations before retrying. Retrying the invite form with the same email repairs
  the replacement's queued intent without creating another pending invitation.
  Retrying the same request repairs its current generation; resend retries must retain
  the same `requestId` and `expectedGeneration`. A periodic repairer also recovers missing
  live jobs and expired claims without resetting their bounded attempt budget. The
  worker rechecks invitation status, expiry and generation before every send, using the
  current address. `smtp_accepted` means accepted by the mail server; it does not promise
  inbox delivery. A failed result commit after SMTP acceptance can cause a duplicate.
  `POST /api/auth/organization/cancel-invitation` uses the same verified management
  authority and expected-team rule, rechecked in the cancellation transaction. Only a
  pending invitation can become canceled; accepted, rejected and already canceled
  invitations return unchanged without rewriting their history.
  Recipient rejection also rechecks the verified recipient and pending, unexpired state
  in its write transaction, so it cannot overwrite a concurrent acceptance or cancellation.
  If cancellation, acceptance, expiry or deletion overtakes dispatch, the request returns
  `409 INVITATION_INELIGIBLE` with the existing no-longer-pending wording. A newer generation
  overtaking dispatch still returns 503; reload before retrying an obsolete resend.
- `/api/calendar/google/callback` is the separate calendar OAuth protocol callback. The
  owner-side connection API is versioned under `/api/v1/calendar-connections`; see
  [Google Calendar connections](/docs/google-calendar).
- `/api/conference/zoom/callback` is the separate conference OAuth callback.
  `POST /api/conference/zoom/events` is Zoom's signed webhook protocol, enabled only by
  `ZOOM_WEBHOOK_SECRET_TOKEN`, independently of OAuth or automatic meeting configuration.
  It authenticates the exact body bytes with `x-zm-signature` HMAC-SHA256 and requires
  `x-zm-request-timestamp` within five minutes of the server clock. Its limit is 16 KiB
  and 120 requests per minute per client per process (503 with `Retry-After` on exhaustion,
  so Zoom can retry; configure `TRUSTED_PROXIES` behind a reverse proxy). It answers `endpoint.url_validation`
  with `plainToken` and its HMAC `encryptedToken`, and handles `app_deauthorized` by
  removing the matching Zoom user's local connection credentials and identity metadata.
  Unknown users, events older than the current OAuth authorization and repeated events
  return 200 without creating records. `deauthorization_time` is required; when
  `ZOOM_CLIENT_ID` is configured, missing/different payload client IDs are ignored. It requires no
  browser session or API key; invalid signatures/timestamps return 401. See
  [automatic Zoom](/docs/automatic-zoom#app-removal-and-event-endpoint) for operator setup.

Magic-link verification failures default to `/sign-in?error=CODE`, where the app explains
the failure and offers a new link. An explicit `errorCallbackURL` still applies (subject
to Better Auth's trusted-origin check); the successful `callbackURL` is unchanged.

## JSON

- Field names are camelCase (`apiKeyId`, `startAt`), matching the TypeScript and zod
  schemas and Better Auth. Enum values are lowercase snake_case (`api_key`, `round_robin`).
- IDs are UUID strings.
- Timestamps are RFC 3339 strings in UTC with a `Z` suffix, e.g. `2026-10-15T09:30:00.000Z`.
  Requests may use any offset and up to nine fractional digits (more is 400
  `invalid_request`); instants are stored and compared with microsecond precision (Postgres
  rounds beyond). Calendar dates are `YYYY-MM-DD`; wall-clock times are `HH:MM` with an IANA
  time zone alongside.
- Every `/api/v1` response, errors included, is sent with `Cache-Control: no-store` (it may
  hold private data, and a cached error could hide a later answer), unless its route sets a
  `Cache-Control` of its own.

## Organization limits

After authorization, an assigned Cloud plan can deny a feature or capacity with HTTP
403 and `{"error":"entitlement_denied","key":"team.members"}`. The CLI preserves
both fields. Public availability and booking responses hide plan details. If policy
resolution fails, admission is temporarily unavailable. An over-capacity team can
still remove members, cancel bookings and revoke access.

API keys and MCP OAuth consents share the minute budget of the credential's
organization, including when booking elsewhere. A full window
returns HTTP 429 `rate_limited` with `Retry-After` in seconds. Existing credential
limits still apply. Browser sessions and anonymous visitors do not use the budget.

中文：通过授权后，云端套餐限制会返回 HTTP 403、`entitlement_denied` 和受限的 `key`。
公开页面不显示套餐信息。策略读取失败时暂停新操作。超额团队仍可移除成员、取消预约和撤销权限。
API 密钥与 MCP OAuth 共用凭证所属组织的分钟额度，跨组织预约也计入。HTTP 429 时按
`Retry-After` 指定的秒数等待。浏览器会话和匿名访问不计入。

## Errors

Every error response has the same shape:

```json
{ "error": "unauthorized", "message": "optional human-readable detail" }
```

`error` is a stable, machine-readable snake_case code that clients may branch on; `message`
is optional and may change. The HTTP status carries the category and the code names the
specific case, e.g. 404 `event_type_not_found`, 409 `slot_taken`. These codes are reserved
for the generic cases in the table below: `invalid_request`,
`unauthorized`, `forbidden`, `not_found` (unknown endpoint), `method_not_allowed`,
`payload_too_large`, `unsupported_media_type`, `rate_limited`, `internal_error`,
`service_unavailable`. Codes are never
renamed within `/api/v1`. Services cannot use these codes except `invalid_request` with
an invalid-input error when enforcing the same schema validation as the transports.

An optional `field` string identifies a stable validation field name. Known values are
`successRedirect`, `successRedirect.url`, `successRedirect.parameters`,
`successRedirect.includeInviteePersonalData`, `successRedirect.allowEmbedParent`, `recurrence` and
`responses.<questionId>` for a rejected routed booking answer.
New values may appear within `/api/v1`; clients must ignore unknown values and fall back
to the error code and optional message. The published schema is an open string, not a
closed enum. The field may be absent, including when talking to older servers.

Notification writes return `invalid_notifications` with a `message` identifying the array
or zero-based rule index, field and violated constraint, for example
`notifications.followUps[1].offsetMinutes: must be between 5 and 43200 minutes` or
`notifications.followUps: at most 3 messages are allowed`. Positions refer to the submitted
arrays before sorting. REST, MCP and CLI return the same detail; submitted values and
host-note content are never included. Branch on `error`, since human-readable messages
may change. Malformed shapes remain `invalid_request`.

An optional `errorAlias` provides an additive, preferred code without renaming `error`.
The OpenAPI `ErrorAlias` schema lists the documented alias code set, generated from the
same registry as the server's response mapping. That set may grow within `/api/v1`.
Clients may prefer a recognized alias and must fall back to `error` when the alias is
absent or unknown, including when talking to older servers. Deprecating an error code
does not schedule its removal from v1: its original `error` value remains for **all of
`/api/v1`**. Renaming or removing it requires a new API version.

| `errorAlias` | Preserved `error` | Meaning |
|---|---|---|
| `zoom_operation_busy` | `zoom_refresh_in_progress` (deprecated) | HTTP 409: another token operation for the same Hourmere owner is in progress, possibly for a different Zoom identity. It does not mean the selected connection is refreshing; retry shortly. |

See [Zoom connections](/docs/zoom-connections) for callback replay and recovery semantics.

| Status | Meaning |
|---|---|
| 400 `invalid_request` | The request is malformed (e.g. invalid JSON) or fails schema validation; `message` names the offending fields. Service-level validation uses specific codes, except shared request-schema validation |
| 401 `unauthorized` | No valid credentials: missing, unknown, expired or revoked session or API key. Sent with `WWW-Authenticate: Bearer` |
| 403 `forbidden` | Valid credentials, but the caller may not do this (e.g. not a member of the organization, or a role that lacks the permission) |
| 403 `insufficient_scope` | The API key is valid, but its immutable scope does not allow this operation; use an appropriate replacement key |
| 404 `not_found` | No such resource or endpoint, or one the caller cannot see |
| 409 | Conflict with the current state (e.g. the slot was just booked) |
| 405 `method_not_allowed`, 413 `payload_too_large`, 415 `unsupported_media_type` | Raised by the HTTP layer for the obvious cases; any other 4xx from it is `invalid_request` |
| 429 `rate_limited` | Too many requests; `Retry-After` gives the seconds to wait when known |
| 500 `internal_error` | An unexpected server error; details go to the server log only |
| 503 `service_unavailable` | The server could not get a database connection in time (`DATABASE_CONNECTION_TIMEOUT`). Temporary: retry after `Retry-After` seconds. Like a 500, it does not say whether an earlier step of the request took effect |

`message` is written for people and is safe to show: it never contains internal error text.

### Where errors come from

Routes call the service layer (`@hourmere/scheduling`), shared with the MCP server so that
people and agents get the same behavior. Services throw `DomainError(kind, code, message?)`
for failures the caller can act on; the server maps the kind to a status and answers
`{ "error": code }` (plus `message` when given):

| `DomainError` kind | Status |
|---|---|
| `invalid` | 400 |
| `forbidden` | 403 |
| `not_found` | 404 |
| `conflict` | 409 |

Anything else a service throws is a bug: 500 `internal_error`, logged on one escaped line.
A lower-level error wrapped as a DomainError's `cause` is logged the same way and never sent
to the client.
New route groups are `RouteModule`s ([`apps/server/src/openapi.ts`](https://github.com/hourmere/hourmere/blob/main/apps/server/src/openapi.ts)) created in [`server.ts`](https://github.com/hourmere/hourmere/blob/main/apps/server/src/server.ts) with
their services and registered by `createApp`; [`apps/server/src/app.test.ts`](https://github.com/hourmere/hourmere/blob/main/apps/server/src/app.test.ts) has a template.

## Authentication

The unused Better Auth endpoints `/api/auth/account-info`, `/api/auth/get-access-token`,
`/api/auth/refresh-token`, `/api/auth/link-social` and `/api/auth/list-accounts` are disabled
with `disabledPaths`: they return HTTP 404 with the body `Not Found`, including for signed-in
sessions, whether MCP OAuth is enabled or disabled. Social sign-in still uses
`/api/auth/sign-in/social` and its callbacks. Calendar and conference connections use their
own OAuth flows and encrypted credentials, separate from Better Auth's sign-in accounts.
MCP OAuth uses `/api/auth/oauth2/*`; its existing consent-management restrictions still apply.

Social authorization accepts only `provider`, `callbackURL`, `errorCallbackURL`,
`newUserCallbackURL` and `disableRedirect`. Any other body field (including `scopes`,
`additionalParams`, `loginHint` and direct `idToken`) or any query field returns 400
`UNSUPPORTED_SOCIAL_AUTHORIZATION_PARAMETERS`, without echoing caller values. This before
hook applies to both Google and Microsoft and also protects `/link-social` if it is enabled
in future. Trusted server-side `auth.api.*` calls retain direct ID-token authentication;
they cannot override authorization parameters. No other installed provider authorization
entrance is enabled: the callback's IdP-initiated branch is unavailable for these providers,
and the generic OAuth and OAuth popup plugins are not installed.

HTTP social authorization requires an `Origin` equal to `PUBLIC_URL`'s origin, even without
cookies. Missing/null origins return 403 `MISSING_OR_NULL_ORIGIN`; other origins return 403
`INVALID_ORIGIN`. The web app's same-origin POST fetch supplies this automatically.
Nonbrowser HTTP clients must send the same Origin. This intentionally tightens Better Auth
1.7.10's default, which skips its origin check when a request has no cookie. Provider
callbacks and trusted server-side calls do not acquire this Origin requirement.

A request is authenticated by one of:

- **API key** (agents, scripts): `Authorization: Bearer hm_…`. Keys belong to a user and act
  in one organization, chosen when the key is created (the user's personal organization by
  default). If the Authorization header is present it alone decides: a bad key is a 401
  even when a session cookie is also sent.
- **Session cookie** (the web app, same origin): set by signing in through `/api/auth/*`.
  Requests act in the session's active organization. Cookie-authenticated requests other
  than GET, HEAD and OPTIONS must come from the app's own `Origin` (CSRF protection), or they
  get a 403: Better Auth checks this for `/api/auth/*`, the shared `requireCaller` middleware
  for `/api/v1`. API key requests are exempt.

`GET /api/v1/instance` needs no credentials: it tells clients what the instance offers before
anyone signs in, such as which sign-in methods are enabled (`signIn.google`, …).
`recurringBookingsEnabled` reports whether the instance admits recurring bookings.
`hostedSignupUrl` is the public destination for attribution and confirmation links, configured
with `HOSTED_SIGNUP_URL` and defaulting to `https://hourmere.com`.
Optional `privacyPolicyUrl` and `termsUrl` are this instance operator's legal-page URLs,
configured with `PRIVACY_POLICY_URL` and `TERMS_URL`. Each field is omitted when unset or
empty, including on self-hosted instances; clients hide the corresponding link.

Public host, team and event reads include a boolean `hideAttribution` for the page owner.
One-time booking links return it on `eventType`. The branding settings response includes it
for the current authorized space’s preview. It is read-only. Clients keep the footer mark
unless the current page explicitly returns `true`. Responses omit plans and policy details.

`GET /api/v1/me` returns the caller, the organization they act in and whether they used a
session or an API key. Its additive `personalOrganizationId` is the caller's own personal
organization UUID, derived from the stored ownership marker independently of the active
organization, or null when no marker exists. Clients must not infer it from organization names.
The MCP server at `/mcp` ([MCP quickstart](/docs/mcp)) accepts API keys and,
when enabled, MCP OAuth grants. Session cookies never authenticate MCP. OAuth grants are
limited to MCP tools and do not authenticate REST requests.

### Organization entitlements

`GET /api/v1/instance` describes common instance ceilings only. For current members,
`GET /api/v1/me` includes optional `organization.entitlements`. Read the same object
directly with `GET /api/v1/organizations/{organizationId}/entitlements`. The ID must
match the active session or the organization bound to a `read` or `full` key.
A `bookings` key or a redacted enrollment session gets no entitlement field and cannot
read the direct endpoint. Both responses use `Cache-Control: private, no-store` and
`Vary: Cookie, Authorization`.

The object contains only `plan`, boolean `features`, numeric `limits` and the policy
`revision`. A null plan uses instance settings and has no additional shared
`api.requestsPerMinute` budget (null). Missing or failed discovery means unknown.
Refresh when switching spaces and after a 403 `entitlement_denied`. Check actual
features and limits even if the plan name and revision are unchanged. Permissions
and resource eligibility still apply.

For booking domain management, check the instance flag `customDomainsEnabled`
and the organization's `domain.custom` feature. Only verified manager sessions
may read or change claims, including on instances where API keys can read
entitlements.

In Cloud, `mail.templates` requires a positive Pro or Team grant and effective
`workflows` in an approved space. A null Cloud plan never grants templates.
Create, update and synthetic preview accept custom content only for `["booker"]`.
Cloud checks delivery separately. Use plain text without links and no subject variables.
Only `{{booking.start}}` and `{{booking.end}}` are available in the body. Custom
mail carries unsubscribe and report actions outside the management API.

### API key scopes

Keys have one immutable scope: `full`, `read` or `bookings`. The web creation form defaults
to `bookings` for AI agents; `read` suits analytics/reporting, and **Full account access**
(`full`) also permits account configuration changes. Existing roles, ownership and host
visibility still apply. Neither `read` nor `bookings` removes existing visible attendee
details or meeting links, and `bookings` can manage previously created bookings you host.

`POST /api/v1/open-time-snippets` is explicitly classified as a booking read: `read`,
`bookings` and `full` keys may call it with personal-owner or team-owner/admin permission.
It reads availability and formats ordinary reusable public links without minting a
capability, reserving a time or changing configuration. The shared service also serves
MCP `generate_open_time_snippet` and CLI `open-time-snippet --json`. See the
[request/response contract](https://hourmere.com/docs/open-time-snippets#request-and-response-reference)
for the 31-elapsed-day bound, language and time-zone defaults, and empty-result behavior.

`GET /api/v1/event-types/{id}/availability-troubleshooting` is a read-only diagnostic that
only `full` keys may call (operation group "Availability diagnostics"), with personal-owner or
team-owner/admin permission. Repeated explanations can reveal when a host is busy, so `read`
and `bookings` keys get `403 insufficient_scope`. The shared service also serves MCP
`troubleshoot_availability` and CLI `troubleshoot-availability`. Its reason `code` is an open
string: new codes may be added within `/api/v1`, and clients must show unknown codes neutrally.
See [Troubleshoot availability](https://hourmere.com/docs/availability-troubleshooting).

Native creation accepts `metadata.scope` with exactly `full`, `read` or `bookings`;
omitting it keeps `full` compatibility, including absent/null metadata. Legacy keys were migrated to `full`.
Top-level `scope`/`scopes`, arrays, combinations and unknown values get
`400 INVALID_METADATA`. Updates containing `metadata.scope`, even the same value, get
`400 API_KEY_SCOPE_IMMUTABLE`. Create a replacement, update clients, then revoke the old key.
Owner-authorized organization updates preserve the original scope. `/api/v1/me` and MCP
`whoami` include `apiKeyScope` for API key callers.

A valid key used for a disallowed operation gets REST `403 insufficient_scope`; invalid,
expired or revoked keys get 401. Public booking/manage-token endpoints remain available
without a key; a supplied bearer must additionally be valid and allow the operation,
without fallback to cookies or anonymous access. Public metadata needs no key. MCP filters
`tools/list` and returns `isError: true` with `insufficient_scope` for direct calls to known
disallowed tools. Reconnect or refresh discovery after replacing a cached client's key.
MCP OAuth retains its existing `mcp:tools` permission.

Native `/api/auth/api-key/create`, `get`, `list`, `update` and `delete` retain their owner
session/trusted-server boundary. Any Authorization header gets `403 SESSION_REQUIRED`,
even with a valid cookie; no key scope authorizes key administration. See
[API keys](/docs/api-keys) for operation tables generated from the shared code registry and
the creation contract. New operations need explicit classification; GET/read-only hints
do not grant scoped access.

Stop every old web/all/worker and other old key-authenticating process before migrating,
then restart all roles with the new code before using scoped keys. Never run old and new
servers side by side once scoped keys exist: old code treats them as full access. Use the
supported backup/restore procedure for rollback.

### Team single sign-on

Read provider summaries at `GET /api/v1/team/sso/providers` and the team policy at
`GET /api/v1/team/sso/policy` as a current, verified team owner or administrator.
REST accepts a browser session or a `read` or `full` API key for the team. On an
enforced team use a session with live SSO proof or a key with a usable delegation.
A machine request missing that delegation gets `403 sso_required`. An enrolled
owner can also read these two resources from the browser with a live recovery grant.
When recovering from another space, send the grant's team ID in `X-Expected-Organization-Id`.

SSO writes under `/api/v1/team/sso` require a browser session, its exact same-origin
`Origin` and `X-Expected-Organization-Id` for the intended team. Omit the
`Authorization` header. Follow the operation's proof and revision requirements.
When a write returns `403 sso_reauthentication_required`, complete its returned
`proofMethods` in the same browser and retry the same input with the returned
`attemptId` as `proofAttemptId`. Use a fresh recovery verification for each
recovery-authorized write.

Both protocol settings default to on. The two reads remain available to authorized
callers in every settings combination. Trust-adding requests through an off protocol
return `404 sso_disabled` and stored team enforcement continues.
See the [REST quickstart](/docs/rest#read-team-single-sign-on-configuration)
and [operation contracts](https://github.com/hourmere/hourmere/blob/main/docs/sso.md#proposed-rest-mcp-and-cli-contracts).

中文：读取提供方与策略需要当前团队所有者或管理员权限。强制 SSO 的团队还要求浏览器证明，
或密钥的有效委托。SSO 写入仅接受同源浏览器会话，须提供目标团队的
`X-Expected-Organization-Id` 并省略 `Authorization`。如需新鲜证明，在同一浏览器完成后
用原输入及 `proofAttemptId` 重试。两种协议默认开启，关闭协议时已有强制策略继续生效。

### Browser organization context

Better Auth's `/api/auth/organization/*` endpoints require browser sessions. Any
Authorization header, including an empty or invalid value, returns `403 SESSION_REQUIRED`
even alongside a valid owner/admin cookie. API keys and MCP OAuth tokens cannot inherit
the browser's organization-management privileges.

`GET /api/auth/organization/list-members` retains Better Auth's offset paging and
`{ members, total }` shape. It counts joined memberships only. Members receive each
membership's IDs, role, creation time and public user summary (`id`, `name`); other
members' email addresses and avatars are omitted. Verified owners and admins also receive
the native member email/avatar fields. Sensitive fields require a current database
membership with only known `owner`, `admin` and `member` role tokens, including an owner
or admin token. Unknown roles and unverified identities receive the public summary.
`get-full-organization` uses the same member projection and omits `invitations` for
non-managers; direct `list-invitations` returns `403 TEAM_MANAGEMENT_ACCESS_DENIED` to
them. The settings page loads the separate, cursor-paged safe invitation summaries from
`GET /api/v1/team/invitations` only for owners and admins.

Organization-scoped browser drafts bind `X-Expected-Organization-Id` to the organization
where the form or action started. Do not replace that value with the active organization
at submission time. A header works with both the strict REST JSON bodies and Better Auth's
separate protocol, without adding fields to either body.

For team REST routes that accept this header, a different current organization returns
`409 organization_context_changed` when the verified session user still owns or administers
the expected non-personal team. For the self-service routes
`POST /api/v1/teams/{teamId}/leave` and the caller's own
`GET /api/v1/team/members/{memberUserId}/departure-impact`, any current member of the
expected team receives that 409, including an ordinary member. Previewing another member
still requires expected-team owner/admin authority. This includes a switch to personal
space or a team where the user is only a member. Expected-team authority is checked before
current-team eligibility; the header never authorizes reading or writing that team's data.
Invalid, personal, missing or inaccessible expected teams receive the uniform
`403 team_management_access_denied`, without revealing existence. For management routes,
a caller who is only an ordinary member of the expected team receives that same 403.
Omitting an optional read header keeps its existing current-team behavior, while required
write headers remain required.
Native team writes use the same mismatch rule with their uppercase
`ORGANIZATION_CONTEXT_CHANGED` and `TEAM_MANAGEMENT_ACCESS_DENIED` codes. Native
`POST /api/auth/organization/leave` also accepts any current expected-team member for
409 recovery; the other native writes retain the owner/admin rule. A missing required
header retains the existing 409 reload refusal. Explicit switching retains its
source-context contract rather than requiring management authority in the previously
active organization.

These browser context checks include the following status changes. They grant no new
permission and do not affect API-key or MCP OAuth authority.

| Request and supplied expectation | Previous response | Current response |
|---|---|---|
| Native `invite-member`, `cancel-invitation`, `update-member-role`, `remove-member`, `leave` or `update`: malformed expected ID | 409 `ORGANIZATION_CONTEXT_CHANGED` | 403 `TEAM_MANAGEMENT_ACCESS_DENIED` |
| The same native management writes (all above except `leave`): expected team differs from the current space and the caller no longer owns/administers it, including ordinary membership, missing teams and personal organizations | 409 `ORGANIZATION_CONTEXT_CHANGED` | 403 `TEAM_MANAGEMENT_ACCESS_DENIED` |
| Native `leave`: expected team differs from the current space and the caller is no longer a member, or the expectation names a missing/personal organization | 409 `ORGANIZATION_CONTEXT_CHANGED` | 403 `TEAM_MANAGEMENT_ACCESS_DENIED` |
| REST `POST /api/v1/team/members/{memberUserId}/removal`: malformed expected ID, or a different expected team the caller no longer owns/administers | 409 `organization_context_changed` | 403 `team_management_access_denied` |
| REST `POST /api/v1/team/bookings/{id}/cancel`: malformed expected ID, or a different expected team the caller no longer owns/administers | 409 `organization_context_changed` | 403 `team_management_access_denied` |
| REST `POST /api/v1/teams/{teamId}/leave`: malformed expected ID, or a different expected team the caller no longer belongs to, including missing/personal organizations | 409 `organization_context_changed` | 403 `team_management_access_denied` |
| Team reads with the optional header: a different expected team still authorized for that read (any member for their own departure preview; owner/admin for management reads) | 403 `team_management_access_denied` | 409 `organization_context_changed` |
| Team reads that did not previously read the header (`GET /api/v1/team/bookings`, `GET /api/v1/teams/{teamId}/readiness`, departure impact, removal records, removal handling): malformed expected ID | 200 (header ignored) | 403 `team_management_access_denied` |
| The same reads: the expected team differs from the current team | 200 (header ignored) | 409 `organization_context_changed` when still authorized for the expected team, otherwise 403 `team_management_access_denied` |
| Session webhook writes: missing or malformed expected ID | 2xx success (header ignored) | 409 `organization_context_changed`, matching session event-type writes |
| Session webhook writes: ordinary member of the expected current team | 403 `insufficient_role` | 403 `team_management_access_denied` |
| Session webhook writes and reads with the optional header: the expected team differs from the current space | Header ignored; request used the current organization | 409 `organization_context_changed` when the caller still owns/administers the expected team, otherwise uniform 403 `team_management_access_denied` |
| Session webhook writes: the caller's own expected personal organization differs from the current space | 2xx success (header ignored; request used the current organization) | 409 `organization_context_changed` |
| Session webhook reads: malformed expected ID or a different expected personal organization | 200 (header ignored) | 403 `team_management_access_denied` |

A still-current ordinary member's stale REST or native leave request retains 409.
Missing required write headers retain 409, and optional-header omission retains existing
reads. The management 403 cases above intentionally avoid distinguishing unknown teams
from teams the caller cannot manage.

The optional read header applies to `GET /api/v1/team/bookings`,
`GET /api/v1/team/invitations`, `GET /api/v1/teams/{teamId}/readiness`,
`GET /api/v1/team/members/{memberUserId}/departure-impact`,
`GET /api/v1/team/member-removals/{operationId}` and
`GET /api/v1/team/members/{memberUserId}/removal-handling`, plus session
`GET /api/v1/webhooks` and `GET /api/v1/webhooks/{id}/deliveries`. Each retains its existing
role and target restrictions when the expected organization matches or the header is absent.

The existing covered endpoints are:

| Write | Endpoint |
|---|---|
| Create a personal or team event type | `POST /api/v1/event-types` |
| Edit, enable or disable a personal or team event type | `PATCH /api/v1/event-types/{id}` |
| Delete a personal or team event type | `DELETE /api/v1/event-types/{id}` |
| Activate a round-robin team event type | `POST /api/v1/event-types/{id}/round-robin/activate` |
| Create an organization webhook | `POST /api/v1/webhooks` |
| Change subscriptions or pause a webhook | `PATCH /api/v1/webhooks/{id}` |
| Delete a webhook | `DELETE /api/v1/webhooks/{id}` |
| Rotate a webhook signing secret | `POST /api/v1/webhooks/{id}/rotate-secret` |
| End a webhook's secret rotation grace | `POST /api/v1/webhooks/{id}/end-secret-grace` |
| Cancel a current-team booking as an administrator | `POST /api/v1/team/bookings/{id}/cancel` |
| Invite or resend an invitation | `POST /api/auth/organization/invite-member` |
| Revoke an invitation | `POST /api/auth/organization/cancel-invitation` |
| Change a member's role | `POST /api/auth/organization/update-member-role` |
| Remove a member | `POST /api/auth/organization/remove-member` |
| Remove a member and return the handling record | `POST /api/v1/team/members/{memberUserId}/removal` |
| Leave a team | `POST /api/auth/organization/leave` |
| Leave a team safely after resolving impact | `POST /api/v1/teams/{teamId}/leave` |
| Change team settings, including name or slug | `POST /api/auth/organization/update` |

For the session writes above, the expected organization must match both the operation's
target organization and the current valid session organization. Missing context and
an authorized context mismatch return HTTP 409: `organization_context_changed` under
`/api/v1`, or `ORGANIZATION_CONTEXT_CHANGED` under `/api/auth`. Inaccessible expectations
use the 403 rules above. The 409 message asks the person to reload.
Inaccessible and missing event-type targets receive the same context refusal on bound
browser writes, so the error cannot reveal another team's objects. The expected ID grants
no access: current membership, verification and role checks still apply. Every session
event-type write requires the header, including personal forms. This prevents an old form
without context from becoming a personal creation after switching or losing team membership,
and prevents a switch into a team from retargeting an unsaved personal draft.
Organization writes and context transitions in the same browser session are ordered across
server processes, so a switch cannot overtake an already checked organization write.

**Team details.** The settings form sends the exact name and slug it opened with, encoded
with `encodeURIComponent`, as `X-Expected-Team-Name` and `X-Expected-Team-Slug`.
`POST /api/auth/organization/update` compares both under the organization write lock.
A failed comparison returns HTTP 409 `TEAM_SETTINGS_CHANGED`, with guidance to reload
the details. Send both headers together. Omitting both preserves the existing protocol
for callers that supply only the expected organization. Creating or changing an address
requires 1–64 ASCII letters, digits or inner hyphens, starting and ending with a letter
or digit. Invalid addresses return HTTP 400 `ORGANIZATION_SLUG_INVALID` and reserved
names return HTTP 400 `ORGANIZATION_SLUG_RESERVED`. New and edited slugs are saved in lowercase.
An update to an address claimed or held by another team returns HTTP 400
`ORGANIZATION_SLUG_ALREADY_TAKEN`, including concurrent claims. The previous address is
held for the same team to reclaim for 90 days. Public links move to the new address
immediately. Old links, including booking links in sent waitlist emails, do not redirect.
Team settings use the browser-session organization endpoint. MCP and CLI credentials
cannot change team details.

Session webhook writes require the same header, including personal-organization writes,
and recheck the live session context inside the locked mutation transaction. Missing or
malformed write expectations retain the event-type 409 reload response. Supplied read
expectations use the optional-read rule above; omitting the header preserves existing
reads. Matching personal-organization expectations remain supported. On writes, the caller's
own expected personal organization also counts as still authorized after switching to a
team, so it receives 409 reload guidance. Another user's personal organization, an
inaccessible team or ordinary membership in the expected team receives uniform
403 `team_management_access_denied`. Reads with a different expected personal organization
retain that 403, including the caller's own personal organization. Ordinary-member session
writes and reads with the header use that same 403 code; reads without the header retain
`insufficient_role`. API keys ignore this browser header and remain pinned to their stored
organization.

The web booking detail also binds cancellation, rescheduling, conference reconciliation
and calendar-copy retries to its opening organization with this header. These four
booking-ID endpoints validate a supplied expectation against the live session,
membership and booking organization inside the write transaction, ordered with session
organization transitions. They retain ordinary host/organizer permissions; the header
grants no administrative access. For compatibility, callers that omit the header keep
the existing booking-ID authorization. API keys and OAuth grants keep their issued context.

On refusal, keep the draft, show reload guidance and ask before discarding unsaved changes.
Never replay the write or switch organizations automatically. Focus/visibility refresh
uses the same unsaved-changes prompt before replacing an organization's drafts. Declining
keeps the old context and draft without repeating the prompt while changes remain unsaved.
After saving, discarding or leaving the draft, the next focus/visibility read follows the
current organization silently. Accepting remounts the page. Explicit conflict reload
discards older background session answers before reloading. The server check also protects
requests that arrive before a refresh.

Team creation, explicit switching and invitation acceptance bind their explicit targets
under their existing rules rather than requiring the previous active organization. Automatic
activation after team creation additionally sends the opening organization as its expected
**source** context. Better Auth checks that source under the existing session transition
lock before activating the explicit target; a conflict keeps the created team and draft
available for recovery. Deliberate switches without this optional header retain their
existing target-bound behavior. Personal
profile, calendar and schedule writes, API-key management and OAuth connection management
are excluded. API keys retain their issued organization, and OAuth grants retain their
consented organization; neither depends on this browser header. Public booking and private
manage-token operations retain their existing authority. The native organization delete endpoint stays closed. The separate
[team deletion flow](#team-deletion) requires owner confirmation when enabled. Team-administrator booking cancellation uses
the same context protection; the existing host booking-ID routes still require the caller
to be a host.

### Team roles

Custom roles are unavailable. The [proposed custom roles design](https://github.com/hourmere/hourmere/blob/main/docs/custom-roles.md)
covers the planned catalogue and compatibility with existing credentials.

The browser paths under `/api/v1/teams/{teamId}` return `404 custom_roles_disabled`
while the feature is hard-off. The existing invitation, team role and booking
permissions continue to apply.

When enabled, `GET /permissions` lists supported team-level fixed decisions and
current custom grants for the session. Individual actions still check objects and
fields. Only a fixed Owner can manage definitions or assignments. Writes require
same-origin browser requests, `X-Expected-Organization-Id` and fresh verification
bound to the input and target. Role edits carry an expected revision, and member
edits carry the expected authorization generation and role revision. Stale edits
return `409 role_revision_conflict`. Role archival requires all assignments to be
cleared first.

The event types, routing forms and workflows pages still show controls based on fixed
roles. Server authorization governs every action. Align these pages with effective
permissions before rollout. After an instance has used custom roles, turning off
the instance runtime switch makes `POST /api/v1/teams/{teamId}/permissions/renew`
return `404 custom_roles_disabled`. Members with an authorization generation greater
than 1 can renew once the operator turns the switch back on.

中文：自定义角色尚未开放，相关接口统一返回 `404 custom_roles_disabled`。现有邀请、
成员角色及预约权限继续适用。开放后，仅固定所有者可通过同源浏览器会话管理角色和分配，
写入须提供预期团队和版本，并重新验证身份。保存时版本不一致会返回
`409 role_revision_conflict`。

活动类型、路由表单和工作流页面仍按固定角色显示控件，每次操作均以服务端授权为准。
正式启用前须对齐这些页面的权限显示。实例使用过自定义角色后，关闭实例运行时开关会使
权限续签接口返回 `404 custom_roles_disabled`。授权代际大于 1 的成员须等到开关恢复后
才能续签。

Team invitations default to `member`; owners and admins may invite only that role,
including when resending. Historical invitations with an elevated or custom stored role
cannot be resent or accepted. Revoke them and issue a new member invitation instead.
Acceptance still requires the exact invited, verified email and does not depend on the
session's active organization. Registration continues to follow the instance's signup policy.
The original inviter must remain a member of the same team. If they left or were removed,
native `get-invitation` and `accept-invitation` return HTTP 400
`INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION`; trusted `auth.api.acceptInvitation`
enforces the same rule.
Acceptance checks this inside its user → organization → session → invitation transaction,
sharing the organization lock with departure/removal. It either commits before departure or
refuses without creating a member or rewriting the invitation. The recipient must ask the
team for a new invitation. An inviter's role demotion alone does not invalidate it.

Native `list-user-invitations` omits invitations whose original inviter no longer belongs
to that team, for both HTTP and trusted `auth.api.listUserInvitations` calls. The stored
invitation status is unchanged; retained rows keep the native response fields and recipient
verification rules. A void invitation also grants no signup exception or sign-in email to
an otherwise ineligible address.

Only a current verified team owner may assign the fixed `admin` or `member` role.
Owner targets cannot be demoted, including by themselves; only their own safe departure
is allowed. Admins cannot change roles, including their own. Ordinary role management
blocks assignment of `owner` and custom roles. Stored comma-separated roles are checked
as exact role tokens.

Role changes, removal and departure retain the same organization row `FOR UPDATE` lock
and defensive current-owner check inside the membership write transaction. Owner-target
role changes and administrative removals receive the uniform access denial before any
write. A safe departure that would leave no owner returns
`409 member_departure_owner_required`, with
`handling.nextStep: add_another_owner_first` and message "The team must retain at least
one owner." The existing `handling.owner: another_owner_is_needed_before_you_can_leave`
remains for compatibility.
Native Better Auth responses use `{code,message,handling}`; REST uses
`{error,message,handling}`. Concurrent conflicting changes can commit only one loss of
ownership. A caller whose authority has already been revoked receives the ordinary access
denial instead.

Team deletion at `/api/auth/organization/delete` returns
`403 TEAM_OPERATION_NOT_SUPPORTED`, including trusted server-side calls, before any
cascade can delete booking history. Owner assignments through `update-member-role`
return `403 TEAM_MANAGEMENT_ACCESS_DENIED`. Personal-organization protections remain unchanged.

These rules apply to direct Better Auth requests as well as the web app. Policy denials
use HTTP 403 `TEAM_MANAGEMENT_ACCESS_DENIED` in Better Auth's error shape; missing and
inaccessible role targets receive the same denial. Browser context mismatches use the
409 or uniform 403 rules above. The server-only Better Auth add-member operation is not an HTTP
onboarding path; joining a team requires accepting a member invitation.

### Account deletion

For the browser steps, see [Delete an account or team](/docs/account-deletion).

Account deletion is disabled by default. When enabled, the worker can claim a request
at the cancellation cutoff. A request stays irreversible during retries. The status changes
to `purged` only after a residual check. Other hosts control their own attendee records.
Contact the host to request removal of those records.

1. In a verified browser session, `GET /api/v1/account/deletion` shows a warning, estimated UTC
   deadlines, the bookings CSV export path, ownership blockers and a preview revision. Export
   before confirming. If a team needs a replacement owner, arrange an accepted transfer where
   available or request deletion of that team first. Enforced SSO also needs a recovery owner.
2. Send the revision to `POST /api/v1/account/deletion/challenge`. Enter the code from the
   existing verified mailbox in the same browser. Within ten minutes, send `revision`, `code`
   and `confirm: true` to `POST /api/v1/account/deletion`. Refresh the preview if ownership
   changed. An exact retry within the proof lifetime returns the original receipt and deadlines.
3. Access stops immediately. Save the private receipt. Send it as `receipt` to
   `POST /api/v1/account/deletion/status` to see the exact UTC deadlines, pending and unresolved
   external copies and failed cancellation deliveries. Already delivered copies may remain.
4. Before 672 elapsed hours (28 days), send `email` to `POST /api/v1/account/deletion/recovery`.
   The response is the same for unknown addresses. Send the new ten-minute code as `code` with
   `confirm: true` to `POST /api/v1/account/deletion/cancel`. The cutoff applies even when
   cleanup is late. The scheduled deletion deadline is 720 hours (30 days) after confirmation.

All POSTs require JSON and the configured browser origin. API keys, OAuth, MCP and the CLI
cannot perform these operations. Codes and receipts belong in request bodies only.
Recovery requires signing in again, reconnecting providers and explicitly republishing.
The personal page and logo remain unavailable until a listed personal event is published.
Cancelled meetings, refund obligations and separate team deletion requests remain in effect.
Manage imported bookings in their source systems.

### Team deletion

`ACCOUNT_DELETION_ENABLED` defaults to off for both accounts and teams. The team keeps its
slug until purge completes. Prior rename reservations keep their original expiry. The native
organization delete endpoint stays closed. Use a verified browser session, same-origin
JSON POSTs and no Authorization header.

1. As an owner of the active team, call `GET /api/v1/team/deletion?organizationId=…`.
   Review the member, booking and integration counts and estimated UTC deadlines.
   Export bookings first. Detach live directory mappings through the approved unlink flow.
2. Send `organizationId`, the exact current `slug` and the preview `revision` to
   `POST /api/v1/team/deletion/challenge`. A 403 with `sso_reauthentication_required`
   starts fresh proof in this browser. Complete the mailbox challenge or, under enforced
   SSO, step up with one of the returned `providerIds`. No administrator, custom permission
   or SSO recovery grant substitutes for owner approval.
3. Within ten minutes, explicitly approve deletion at `POST /api/v1/team/deletion` with
   those same three fields, `confirm: true` and the attempt ID as `proofAttemptId`.
   Refresh stale previews. Access stops immediately. Each member receives a private notice.
   Send the private `receipt` to `POST /api/v1/team/deletion/status` from any signed-in space
   to check the exact UTC deadlines and progress.
4. Before 672 elapsed hours (28 days), an owner at the time of the request who still holds
   that membership can send `receipt` and `confirm: true` to `POST /api/v1/team/deletion/cancel`.
   Complete fresh proof and repeat with `proofAttemptId`. A suspended owner must recover
   their account first. An enforced team must retain a live accepted recovery owner.
   The cutoff applies even if cleanup is late. The live deletion deadline is 720 hours
   (30 days) after approval. Backups expire within a further 30 days.

Cancellation notifies members privately. Sign in again, reconnect services, issue new
credentials and invitations, and republish explicitly. The team page returns when a listed
team event is published. Cancelled meetings and refund obligations stand. Manage imported
meetings at their source. Personal spaces and unrelated teams stay available.

中文：团队删除默认关闭。仅当前团队已验证的所有者可以确认准确的团队网址标识、核对影响并通过
邮箱或强制 SSO 二次验证后单独批准。成员会分别收到通知，可用回执查询进度。申请时的所有者
须仍持有原成员身份，方可在 28 天截止前凭新验证取消。若账户也在等待删除，须先恢复账户。
恢复团队后请重新登录、连接服务、邀请成员并发布。已取消的会议不会恢复。
未撤销时，系统会在确认后的 30 天内清除范围内的在线数据，备份最多再保留 30 天。
请参阅[删除账户或团队](/docs/account-deletion#中文操作指南)。

### Team ownership transfer

Instances can enable a dedicated transfer in **Settings → Members** with
`TEAM_OWNERSHIP_TRANSFER_ENABLED=true`. A verified current owner offers ownership to a
verified, manually managed member or admin. For 24 hours the named recipient can accept
or decline the offer. Acceptance promotes the recipient to owner and makes the initiator
an admin in the same transaction. The current roles stay in effect while the offer is
pending and after a decline, revocation, expiry or invalidation. Personal calendars,
provider authorizations and existing agent credentials retain their original bindings.

The dashboard uses `GET` and `POST` on `/api/v1/teams/{teamId}/ownership-transfer` and
`POST` on its `/{transferId}/confirm`, `/{transferId}/decline` and `/{transferId}/revoke`
subpaths. Each request needs a verified browser session and `X-Expected-Organization-Id`.
Writes also need the exact instance `Origin`. Requests carrying `Authorization` are
refused. The offer and acceptance require fresh mailbox verification or enforced SSO
step-up. Revocation is available to current verified owners, while only the original
recipient can decline. These operations have no MCP or CLI equivalent.

中文：实例开启功能后，所有者可在「设置 → 成员」向已验证的普通成员或管理员发起转移。
接收人可在 24 小时内接受或拒绝。接受后，接收人成为所有者，发起人成为管理员。
发起和接受需要在各自的浏览器会话重新验证。个人日历、第三方授权和现有代理凭证仍绑定原身份。

### Team invitation delivery summaries

Owners and admins manage invitations in Settings → Team members. Each pending row offers
**Resend invitation** and a confirmed **Cancel invitation** action. Select **Expired** for
**Send a new invitation**, which atomically cancels the expired invitation and creates a new
ID under the acting administrator. The page follows the returned ID, rereads server state
after actions and displays joined, cancelled or queued outcomes independently of the filter.
Rows with `invalidReason: "inviter_left"` show **No longer valid** and explain that a current
owner/admin must cancel the old invitation and send a fresh invitation using the invite form.
Resend and the expired-row replacement action are unavailable for these rows;
cancellation remains available.

`GET /api/v1/team/invitations/{invitationId}` returns one current `TeamInvitationSummary`
without list pagination or lifecycle filtering. `POST /api/v1/team/invitations/{invitationId}/cancel`
requires JSON `{}` and returns that summary after locking the invitation. Both require
`X-Expected-Organization-Id`, a verified current team owner/admin session and no Authorization
header; cancellation also requires same-origin CSRF checks. Missing and other-team IDs return
uniform `403 team_management_access_denied`. Context drift returns `409 organization_context_changed`.
Cancellation serializes with resend and acceptance. It only voids a still-pending invitation;
if joining won, the result remains `accepted` and the member remains joined. Native acceptance
commits the accepted status and matching membership in one transaction, including session
activation. Native team creation likewise commits the organization and creator-owner
membership together. Repeating cancel is safe. Native Better Auth `cancel-invitation` uses the same locked policy. A submission
already in flight may still be accepted by SMTP, while the cancelled link cannot join.

The additive `generation` is the expected generation for resend. `resendDeniedReason` is
null when eligible, otherwise a fixed admission code (role/lifecycle, already a member,
generation cap, live delivery, cooldown, duplicate active invitation, pending limit or request
budget). `resendRetryAfterSeconds` gives the remaining 1–60 seconds for cooldown, otherwise
null. Eligibility is an observation and reserves no capacity; the write always rechecks it.

`GET /api/v1/team/invitations` is Hourmere's own versioned read protocol, independent
of Better Auth's invitation response schemas. It lists only the browser session's current
team and requires a current verified owner/admin. Missing or invalid sessions, personal
organizations, ordinary or removed members and any Authorization header receive the same
`403 team_management_access_denied`, without `WWW-Authenticate`. Authorization headers
are rejected before resolving API-key/OAuth credentials, even alongside a valid cookie.
The route uses the shared team-management access middleware and rechecks current authority
before reading invitations. It is session-only REST; MCP and CLI credentials grant no
team invitation management authority.

Browsers may send optional `X-Expected-Organization-Id` to bind every page and retry to
the team where the invitation section opened. A switch to any other organization, including
personal space or a team where the reader is only a member, returns
`409 organization_context_changed` if the reader still owns or administers the expected
team, with guidance to reload, before any summaries are read. Invalid, personal or
inaccessible expected teams retain the same `403 team_management_access_denied`.
These checks cover the first page without a cursor. The header grants no
authority and must match the session's current team. Omitting it preserves existing
current-team reads.

The envelope is `{data,nextCursor}`. `limit` accepts 1–100 (default 50); pass the opaque
`nextCursor` as `cursor` in the same team with the same filters until it is null. Optional
`status` accepts `pending`, `accepted`, `canceled`, `rejected`, `expired` or `unknown` and
filters the derived lifecycle before pagination. In particular, `status=pending` excludes
expired pending rows using the database clock, and terminal or unknown rows cannot
produce empty intermediate pages. Omitting `status` retains all lifecycle states.
Ordering is invitation ID
ascending, with an exclusive keyset boundary: deleting a previous row or inserting before
the boundary does not shift later pages. Later inserts can appear. A cursor from another
team returns `400 invalid_cursor`; malformed query parameters return `400 invalid_request`.

Each item contains exactly these fields in the current implementation. Published OpenAPI
response objects remain extensible for additive v1 changes.

| Field | Meaning |
|---|---|
| `id` | Invitation UUID. |
| `email` | Invited recipient address, visible only to verified owners/admins of this team. |
| `status` | `pending`, `accepted`, `canceled`, `rejected`, derived `expired` or `unknown`. Only stored pending invitations with `expiresAt <=` the database clock become expired; terminal statuses take precedence. Unrecognized stored statuses map to `unknown`, stay in pagination and never count as pending or allow resend. |
| `invalidReason` | Additive derived validity: `inviter_left` when a pending or expired invitation's original inviter has no current membership in this team, otherwise null. Lifecycle status, pagination and status filters are unchanged, and the invitation row is not rewritten. Demotion while retaining membership keeps this null. |
| `createdAt` | Stored invitation creation time in UTC. |
| `expiresAt` | Stored invitation expiry in UTC. Reading does not renew expiry or change status. |
| `delivery.state` | Current generation's `queued` (waiting to send, including retry), `sending` (submitting to the mail server), `smtp_accepted` (accepted by the mail server), `failed` or `skipped`; `unknown` if no delivery row remains. Mail server acceptance does not imply inbox delivery, reading or joining. |
| `delivery.attempts` | Stored current-generation attempts (0–4), or null without a delivery row. |
| `delivery.lastAttemptAt` | Database time when the latest attempt was recorded in the current generation. Null before any attempt, for unknown legacy attempt times or without a delivery row. Later outcome updates do not replace it. |
| `delivery.lastErrorCode` | Fixed classification below, or null. No raw provider error text. |
| `resendAllowed` | Current member-invitation eligibility, original inviter membership and actor/team/recipient request budgets. Unexpired resend checks the 60-second cooldown, generation cap and live sending lease; expired replacement checks recipient membership, active duplicates and the team pending limit. This read spends no budget and reserves no permission; resend checks again. |
| `generation` | Current generation (1–32), or 1 for legacy invitations without retained delivery metadata. |
| `resendDeniedReason` | Null when allowed, otherwise the fixed admission code describing why resend or replacement is unavailable, including `INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION` for a void invitation. |
| `resendRetryAfterSeconds` | Remaining cooldown seconds (1–60), otherwise null. |

Delivery error codes are `transport_error`, `smtp_auth`, `smtp_temporary`, `smtp_permanent`,
`smtp_not_configured`, `mail_rate_limited`, `mail_suppressed`, `interrupted`, `attempts_exhausted`,
`invitation_ineligible` and `legacy_delivery_unknown`. These are stored diagnostic
classifications, distinct from the endpoint's HTTP errors. Accepted, canceled,
rejected or unknown invitations cannot be resent; elevated/custom historical roles are ineligible.
Expired pending invitations require a new ID; the explicit action cancels the expired row
and creates its replacement atomically if admission permits.
An exhausted current generation can be explicitly resent if the new-generation rules allow it.

Recipient addresses are returned only to the current team's verified owners/admins.
Members, other teams and API-key/OAuth callers cannot read them through this endpoint.
No inviter identity, role, message body, invitation link/token, credential,
job ID, lease identity, resend request ID or raw third-party error is returned. The endpoint
does not send mail or change the invitation or delivery records.

### Member departure preview

`GET /api/v1/team/members/{memberUserId}/departure-impact?teamId={teamId}` lists the
team event types and confirmed, not-yet-ended bookings affected by a member leaving.
It requires a current verified browser session in that team. Members can inspect themselves;
owners and admins can inspect current members of their team. Inaccessible and missing targets
receive the same `403 team_management_access_denied`. Missing or invalid sessions and any
Authorization header, even alongside a valid cookie, receive that same denial without a
`WWW-Authenticate` challenge. Personal data and other teams are excluded.

The response contains `evaluatedAt`, `eventTypes` and `bookings`; each collection has `data`,
`nextCursor` and `totalCount`. Independent `eventTypesLimit` and `bookingsLimit` accept 1–100
(default 50); follow the corresponding cursor as `eventTypesCursor` or `bookingsCursor`.
Counts cover all matches, independently of pagination. Results are recalculated on every
request. Event types give a host-dependency reason; booking fields use the team administrator
whitelist plus `inProgress` and `handling`.

Bookings with `start <= evaluatedAt < end` remain in the list and require waiting until
they end or coordinating offline (`wait_until_end_or_coordinate_offline`). Future bookings
use `coordinate_cancellation`, subject to separate authorization and existing cancellation
time rules. This read neither cancels bookings nor authorizes leaving or removing a member.
See the [full response and pagination contract](https://github.com/hourmere/hourmere/blob/main/docs/member-departure-impact.md).

### Immediate member removal

`POST /api/v1/team/members/{memberUserId}/removal` accepts the strict body `{teamId}`
and requires `X-Expected-Organization-Id`. A current verified owner can remove an admin
or a member; an admin can remove a member only. Owner targets, administrative self targets,
missing and inaccessible members receive the same `403 team_management_access_denied`
before any write. Owner targets allow only the owner’s own safe departure. The locked
write transaction retains a defensive owner count; its stable
`409 member_departure_owner_required` uses message "The team must retain at least one
owner." and `handling.nextStep: add_another_owner_first`.
Missing or invalid sessions and any Authorization header, even with a valid session
cookie, receive that same denial without a `WWW-Authenticate` challenge. Authorization
headers are refused before credentials are resolved. Cookie writes require a same-origin
Origin or Referer. The header and body `teamId` must match the current session team.
Missing context or a stale expectation for a team the caller still owns/administers
returns `409 organization_context_changed` without writing; malformed or inaccessible
expectations return the uniform 403. Reload the page before submitting again.

The membership revocation, affected event-type deactivation and removal operation record
commit together. Individual and collective team types using the member are deactivated;
round-robin types are deactivated when no other current verified team host remains.
Personal event types and other teams are untouched. Existing bookings and saved hosts
remain intact. Repair affected configurations and explicitly reactivate them before taking
new bookings. For another member, Better Auth's native `remove-member` endpoint uses the
same transaction and target policy, with its own response and error format. A native
self target uses safe team departure instead, including the owner and impact checks
described below. REST immediate removal refuses self targets; use the safe departure
route so dependency checks and the personal-organization fallback run together.

The REST response is `{operationId, memberUserId, deactivatedEventTypeIds}`.
`GET /api/v1/team/member-removals/{operationId}?teamId={teamId}` lets current verified
owners/admins read the handling list after the member has been removed. It returns
`id`, `memberUserId`, `removedAt`, `evaluatedAt`, `reason: "member_removed"` and
`bookings: {data, nextCursor, totalCount}`. Bookings use the departure preview's field
whitelist and handling reasons, with confirmed bookings ending after `evaluatedAt`.
`limit` accepts 1–100 (default 50); follow `nextCursor` as `cursor` with the same team
and removal ID. Pages use exact stored start time and ID; counts cover all current matches.
Each request recalculates unfinished bookings. The record does not grant cancellation
permission or relax cancellation time rules. Inaccessible and missing records share the
same 403 denial. This read is session-only and does not expose the general operation log.
After a native removal, use
`GET /api/v1/team/members/{memberUserId}/removal-handling?teamId={teamId}` to discover
the latest removal's handling list without an operation ID. It has the same response,
access rules and pagination bounds; its returned `id` pins that record for subsequent
requests through the removal-record route.

### Safe team departure

`POST /api/v1/teams/{teamId}/leave` requires a verified browser session, an empty JSON object
and `X-Expected-Organization-Id` bound to the team where the action started. Missing or
invalid sessions and any Authorization header return `403 team_management_access_denied`
without a `WWW-Authenticate` challenge, even alongside a valid cookie. Authorization
headers are rejected before credential resolution. A stale expectation returns
`409 organization_context_changed` when the caller is still a member of that non-personal
team, in any role; a non-member receives the uniform 403. Reload before retrying.
The same membership rule applies to native `/api/auth/organization/leave` and the caller's
own departure-impact preview. Management routes retain the owner/admin rule.

An owner needs another current owner before leaving. The locked refusal is
`409 member_departure_owner_required`, with the message "The team must retain at least one
owner." and `handling.owner: another_owner_is_needed_before_you_can_leave`.
The owner check and the event/booking impact recheck share the membership transaction's
organization write lock. The handling object also includes
`nextStep: add_another_owner_first`. Native `/organization/leave`, including an exact
sole `owner` role, and self-directed native removal return the same stable 409 code.
Two owners leaving concurrently cannot both succeed, including races with removal or
demotion.
Unresolved impact returns `409 member_departure_blocked` with bounded `impact` pages and
handling steps. Success revokes membership and returns the personal `organizationId`.
See the [full safe departure contract](https://github.com/hourmere/hourmere/blob/main/docs/member-leave.md).

### Integration settings

The user's own `full` API keys can list Google and Microsoft calendar connections and status,
refresh their calendar list, choose conflict calendars, set or clear the writeback destination
and sync a selected calendar. CalDAV connection metadata and settings require the owner's
browser session. API key listings omit any CalDAV writeback destination. API keys may also list
their Zoom connections and select their own meeting-mode connection for automatic Zoom
on personal or single-host team event types they actually host. Connections belong to the
user across organizations; event-type writes still require the acting organization's
permissions and the actual host's identity. Another administrator cannot select a host's
private connection. IDs do not grant access to another user's connections.

Calendar settings, calendar refresh/sync and private Zoom configuration writes recheck the
API key inside the write transaction, after locking its owner. The key must still exist,
be enabled and unexpired, and belong to the same user and acting organization. Revocation
before that check returns the same `401 unauthorized` and `WWW-Authenticate: Bearer` as a
key rejected at request authentication, without changing settings or contacting a provider.

OAuth authorization, code exchange and disconnect require a live browser session.
Explicit Zoom credential refresh also remains session-only. Calendar list refresh and sync
may internally refresh existing access tokens without exposing them or granting new scopes.
Cookie-authenticated writes retain the same-origin requirement; API keys use bearer
authentication. `read` and `full` API keys can read the connection metadata; `bookings`
cannot. Read-only MCP `list_calendar_connections` and `list_conference_connections`
reuse the REST services with the same ownership checks, including for MCP OAuth grants.
Settings mutations use REST with a `full` API key; MCP OAuth grants remain limited to MCP tools.

### Event-type notification settings

Protected `EventType` responses include `notifications: {reminders, followUps}`. Creation
accepts this optional field; omission uses one 1440-minute reminder for invitee, guests
and host, with no follow-ups. `PATCH /api/v1/event-types/{id}` preserves it when omitted
and replaces it atomically when supplied. Both arrays are required for a replacement;
`null` is invalid and two empty arrays disable all scheduled messages.

`PUT /api/v1/event-types/{id}/notifications` accepts only `{notifications}` and returns the
full protected `EventType`. MCP `set_event_type_notifications` and CLI
`set-event-notifications` accept `{id, notifications}` and return that same representation.
All use the same service, personal-owner/team-owner-or-admin permissions and organization
boundary. Browser writes retain same-origin and `X-Expected-Organization-Id` checks.
API keys require `full`; `read` and `bookings` cannot change settings. MCP OAuth retains
its existing grant and organization boundary. Public event metadata omits these settings,
and public booking requests cannot override them.

Each rule requires `id`, `offsetMinutes`, and `recipients: {invitee, guests, host}` with
three booleans and at least one `true`. IDs are 1–64 ASCII letters, digits, `_` or `-`,
except `__proto__`, and unique across both arrays. Retain a logical rule's ID across edits
and retries. Each category requires distinct offsets: whole elapsed minutes from 5 to
43200 inclusive, at most five reminders and three follow-ups. Responses sort reminders by
descending offset and follow-ups by ascending offset.

Follow-ups alone accept optional `hostNote`: plain text of at most 2000 UTF-16 code units
after CRLF-to-LF normalization and bidi embedding/isolate-control removal. Controls other
than LF, including tabs, are rejected. Notes are escaped body text; placeholders remain
literal and no subject, header or generated link uses the text. An instance with
`FOLLOW_UP_HOST_NOTES_ENABLED=false` rejects explicit notes, including empty strings, and
omits saved notes when sending. See [host-note policy](/docs/notifications#host-notes-and-hosted-email-abuse-controls).

Wrong types, missing or unknown fields, `null`, or a note on a reminder return
`400 invalid_request`. Counts, bounds, fractional offsets, ID format/duplicates, duplicate
offsets, empty recipient selections and invalid/disabled notes return
`400 invalid_notifications`. The shared NUL/malformed-Unicode request guard still returns
`invalid_request`. Saves never send mail or alter existing booking snapshots; reschedules
inherit the original snapshot. No new booking fingerprint fields are introduced.

## Validation

Input is checked in two layers:

- **Shape** (the route's zod schema): JSON syntax, types and required fields. Request objects
  are strict: an unknown field (often a misspelling) is refused, not ignored. A route may also
  pre-check simple formats and lengths. Failures are 400 `invalid_request`, with `message`
  naming the fields.
- **Values and meaning** (the service, shared with the MCP server): the service validates
  every value it relies on, formats, lengths and ranges as well as anything that needs the
  database or domain rules, e.g. that a time zone exists, that answers fit the event type's
  questions, or that a slot is still free. Failures use specific codes (400 `invalid_slug`,
  `invalid_questions`, `invalid_responses`, 409 `slot_taken`, …). Services never rely on a
  route having checked something.

MCP tools reuse the routes' zod schemas, so the same input fails the same way over REST and
MCP. The OpenAPI document still describes limits (`maxLength`, `pattern`, `minimum`, …) as
metadata where only the service enforces them.

Free text (names, emails, answers, reasons, question labels and options, schedule names, event
type titles and descriptions, location addresses and links) must be well-formed Unicode
without control characters: no NUL, C0 or C1 controls, DEL, U+2028 or U+2029; only multi-line
fields (long answers, reasons, event type descriptions) may contain tabs and line breaks.
Services refuse anything else with the field's code (`invalid_invitee`, `invalid_guests`,
`invalid_responses`, `invalid_reason`, `invalid_questions`, `invalid_schedule`,
`invalid_event_type`, `invalid_location`), using the helpers in
[`packages/scheduling/src/text.ts`](https://github.com/hourmere/hourmere/blob/main/packages/scheduling/src/text.ts).
As a safety net for every `/api/v1` route, a JSON body with NUL or a lone surrogate anywhere
(values or keys) is refused with 400 `invalid_request` when the route reads it, before the
route can use it.

Request bodies are limited to 64 KB on all of `/api`, sign-in included, unless a route
declares a different limit (`routeBodyLimit` in [`apps/server/src/body-limit.ts`](https://github.com/hourmere/hourmere/blob/main/apps/server/src/body-limit.ts)); beyond the limit, 413
`payload_too_large`. A `Content-Length` over the limit is refused at once; any other body
(e.g. sent chunked) is counted while the route reads it, which also stops a body longer than
its `Content-Length`. Nothing reads the body before the route needs it: rate limits and
authentication refuse a client (429, 401) without reading what it sends. Because the size
and text checks decide while the body is read, a route reads (and validates) its body before
doing anything with side effects, and never swallows a failed read. Limits count the bytes as
sent: request bodies are never decompressed (`Content-Encoding` is not supported). A route's
limit must be at least its largest legal request with every string at its maximum length and
every character escaped as `\uXXXX` (6 bytes, as e.g. Python's `json.dumps` sends by
default). Creating a booking allows 2 MB: its largest legal request (20 multi-select answers
choosing all 50 options of 200 characters, plus the invitee and 10 guests) is about 1.23 MB
that way. Cancel and reschedule bodies stay far below 64 KB (a reason is at most 1000
characters). Creating or changing an event type allows 2 MB (20 questions with 50 options of
200 characters come to about 1.29 MB), as do creating or changing a schedule (a day can hold
1440 one-minute intervals: about 1.23 MB for a week); setting one date's override allows
256 KB (about 176 KB for 1440 intervals).

### Display names

Account display names are updated with `PATCH /api/v1/profile/name` and a strict
`{ "name": "Ada Lovelace" }` body (4096-byte maximum). The shared service trims and validates
1–200 UTF-16 code units of well-formed single-line text, returning `invalid_display_name`
on invalid values. The result is `{ "name": "Ada Lovelace" }`. This affects only the caller,
works before profile onboarding and across acting organizations, and accepts the same
session/API-key authentication as profile updates. The legacy Better Auth update-user guard
remains enforced so that endpoint cannot bypass the text rules.

Account creation through magic links, Google and Microsoft applies the same text bounds by
sanitizing rather than rejecting provider names: repair malformed Unicode, replace controls
and line separators with spaces, trim, and clip to 200 UTF-16 code units without splitting a
surrogate pair. A name that becomes empty stays empty until the person chooses one.

## Lists

`GET /api/v1/analytics/bookings` returns bounded daily activity counts (at most 90 inclusive
calendar dates), with explicit `startDate`, `endDate` and IANA `timeZone`. Personal owners
and team owners/admins may read the acting organization's totals; ordinary members receive
`403 insufficient_role`. It reports stored operation dates, excludes reschedule withdrawals
from cancellations, and includes no booking or attendee details. See [Booking activity](/docs/analytics)
for the retained-record and deletion semantics.

A list response is `{ "data": [ … ] }`. Lists that can grow without bound use cursor
pagination and add `nextCursor`: pass it as `cursor` (with the same filters) for the next page;
it is null on the last page. Cursors are opaque; `limit` sets the page size (1–100, default
50). Small lists return everything and have no `nextCursor`.

`GET /api/v1/team/bookings` lists the browser session's current team's bookings for current
verified team owners/admins, including meetings hosted by other members. It accepts the
same time/status filters, `order`, `limit` and opaque `cursor` as the host booking list.
Pagination uses start time and ID, retaining microsecond cursor precision; collective
bookings appear once. Inserts before a cursor do not shift later pages; later inserts can
appear after it. Missing or invalid sessions, personal organizations, ordinary or removed
members and API-key/OAuth callers receive the same `403 team_management_access_denied`,
without revealing team existence. Any Authorization header is denied even alongside a
valid owner/admin session cookie. The route uses the shared team-management access check
and caller Origin/Referer handling. Responses contain only ID, status, `isRescheduled`, start/end,
`cancelledAt`, associated `eventType: {id,title,publicBookingPath}` (null title after deletion), saved
`canManageNoShow`, `hosts: [{userId,name,timeZone,isCurrentMember}]` and
`attendees: [{id,name,email,timeZone,isBooker,noShowMarkedAt,noShowMarkedBy}]`, inside
`{data,nextCursor}`. Attendee IDs identify individual rows even when emails match; the
nullable marker fields record the marking instant and account ID. `canManageNoShow`
indicates whether attendance can currently be changed. These fields are additive and
clients must tolerate their absence from older servers. The read-only `timeZone`,
`isCurrentMember` and `publicBookingPath` fields are additive and nullable. Host zones come only from public profiles; a missing profile
returns null. Membership refers to the booking's team, including false for saved hosts who
left. The public path is present only while the event type exists, is enabled and its
current configuration is publicly bookable; otherwise it is null. These additions apply
only to this list, without expanding member-departure or removal previews. No answers,
free-text titles/reasons, management capabilities, calendar
copies, conference URLs or reschedule-chain IDs are included. Cancelled reschedule
predecessors and their successors are separate rows.

For attendee reads and marking, non-host team owners/admins likewise need a browser
session. API keys of every scope and MCP OAuth may read or mark only attendees of bookings
they host in the current organization. REST attendance endpoints, MCP attendance tools
and CLI attendance commands return `booking_not_found` for other bookings, exactly as
for a missing booking. See [marking no-shows](/docs/no-shows).

`POST /api/v1/team/bookings/{id}/cancel` lets the same current verified owner/admin browser
session cancel a booking of its current team before the booking starts. Send
`X-Expected-Organization-Id` from the team where the action started and an optional strict
`{ "reason": "…" }` body (at most 1000 characters). A same-origin `Origin`, or a same-origin
`Referer` when Origin is absent, is required; missing sources, `Origin: null` and other
origins receive 403 `forbidden`. A missing expected organization, or a stale expectation
for a team the caller still owns/administers, receives 409 `organization_context_changed`;
malformed or inaccessible expectations receive 403 `team_management_access_denied`.
Reload before deciding whether to submit again.

Success returns 200 `{ "cancelled": true }`. A cancellation already committed in this team
returns 409 `booking_already_cancelled`, including a retry after a lost response. Reload the
team list to see the saved state; that response queues no additional notifications. Concurrent
cancellations commit one cancellation and one notification set. Missing, other-team,
personal and already-started bookings receive the same 403 `team_management_access_denied`.
Current membership and role are rechecked under the write locks. API keys, including a key
alongside a session cookie, receive the same denial for every target; MCP OAuth tokens do
not authenticate REST and receive 401. An Authorization header never falls back to cookies.

Cancellation retains the saved hosts and conference organizer, attributes the operation to
the acting administrator, and queues the normal host/attendee cancellation notifications
and conference cleanup in the same transaction. Team administration grants no host
reschedule or organizer-only conference retry authority. Existing host, private-link, REST
API-key and MCP cancellation permissions and retry responses remain unchanged.

Booking lists accept `endAfter` (end strictly after this instant) and `endTo` (end at or
before it), alongside the existing start-time `from`/`to` filters. The web app splits Upcoming
and Past at the end time, so a meeting in progress stays Upcoming. Ordering and cursors
remain based on start time and ID; keep all filters when paginating.

Both booking lists also accept the optional `status` (`confirmed` or `cancelled`) and the
optional search `q`: at most 100 characters after trimming, matched case-insensitively
against the invitee's name and email and the current event type title, with `%`, `_` and
`\` taken literally. A search only narrows the caller's existing host or team list and is
refused with `400 invalid_request` when too long or containing control characters. The web
app adds a Cancelled tab (`status=cancelled`, newest first) and a search box to the host's
bookings page; CSV export does not take `q`. See
[searching the booking list](/docs/rest#search-the-booking-list).

Authenticated host booking lists and details add optional `rescheduledToId`: the immediate
successor in the same organization that the caller also hosts, or null when none is
available. It is included even when the successor is outside the current page or filters,
and omitted from public/manage responses. Rescheduling still leaves the predecessor's API
`status` as `cancelled`; the host UI uses this link to label that withdrawal `Rescheduled`.

Host lists and details also add optional `eventTypeTitle`, the event type's current title
(null when deleted). The stored `title` remains the original booking title. The web app
localizes its generated composition only when it exactly equals `eventTypeTitle` +
`" with "` + the booker's saved name; custom titles, older titles after event-type renames,
and titles without current event metadata remain unchanged. Public/manage responses omit
`eventTypeTitle`.

## Booking readiness reads

`GET /api/v1/event-type-hosts` remains an owner/admin host-assignment directory for teams,
containing only current members with verified email addresses. Each entry includes `id`
(user ID), `memberId` (current team membership ID) and `name`. The membership ID can be
used with the coarse member-readiness read below. Pending invitations are excluded;
membership changes appear on the next directory load without rewriting saved hosts.

`GET /api/v1/teams/{teamId}/member-readiness?memberIds=<comma-separated UUIDs>`
returns coarse health checks for 1–100 displayed membership IDs in one request.
Owners and admins receive only current members of that team; ordinary members receive
only their own requested row. Other membership IDs are omitted. The verified browser
session must still belong to the acting team. API keys and OAuth credentials receive
the uniform `403 team_management_access_denied`. Optional
`X-Expected-Organization-Id` binds the read to its opening team, returning
`409 organization_context_changed` when an authorized member switched spaces.

The response is `{organizationId,members}`. Each member has the shared coarse summary
and `health.defaultSchedule`, `health.selectedCalendars` and
`health.conferenceAccounts`. Schedule and calendar fields use the shared readiness
states. Conference account health is `connected`, `not_connected`,
`attention_required` or `check_failed`; connection alone does not establish eligibility
for automatic meetings. Owners and admins may see these coarse health fields for other
members, including whether a conflict calendar is selected or a conference account is
connected. Providers, calendar and connection IDs, account counts, private schedule or
calendar names, account emails, event details and busy maps are excluded. Default
schedules belong to the user across teams.
These cached checks do not search slots or promise bookability, and basic bookings
do not require an external calendar or conference account.

`GET /api/v1/readiness/self` returns the current member’s own readiness detail. In their
personal organization it also returns their personal event-type readiness; in a team it
returns only that member’s detail. It requires a current verified web session and current
membership. API keys and OAuth callers cannot use readiness reads.
On the self read, an `Authorization` header takes precedence over the session cookie: a valid API key plus
a cookie receives `403 readiness_access_denied`; an invalid bearer or MCP OAuth access
token receives `401 unauthorized`, even alongside a valid cookie. There is no `userId`,
organization or audience override; unknown query fields receive `400 invalid_request`.
The member's calendar details report `syncError: "calendar_removed"` when Google or
Microsoft no longer lists a retained calendar, or Google returns 404 while syncing its
events. Refresh the calendar list and review the conflict selections.

`GET /api/v1/teams/{teamId}/readiness` returns minimal member and event-type summaries for
the acting team, through the shared team-management access check. Only current verified
team owners/admins can read it. Missing sessions, ordinary members, other teams and
nonexistent teams receive the same `403 team_management_access_denied`. Any Authorization
header is denied even with a valid owner/admin cookie. The summary includes coarse reasons such as
`calendar_attention_required` and repair kinds; it excludes private calendar/account data,
schedules, exact sync times, provider errors and busy-time details.
Names are returned only for verified members with a nonempty, valid display name;
otherwise `displayName` is the neutral label `Team member`. It never falls back to email.
The path's `teamId` must match the session's current active team, even if the caller
manages another team. Each request rechecks organization context and current roles, so
switching organizations, demotion or removal cannot reuse an earlier authorized summary.
After membership removal the ordinary caller resolver may fall back to the person's
personal organization; the self response then describes that current context only.

Both reads use cached server-side configuration and sync facts, without live provider calls.
Enablement, round-robin activation, configuration, sync and check results remain separate.
No external calendar is required for basic checks. A successful summary describes its check
time and does not promise available slots or reserve a booking; booking still rechecks its
current prerequisites. Unknown or failed checks remain `not_checked` or `check_failed`.

The self response is `{member,eventTypes:{data,nextCursor}}`. Each item contains
`subject:{kind,id,organizationId}`, `audience:"self_detail"`, `enablement`, `activation`,
`evaluatedAt`, `scope:"configuration_and_cached_sync"`, `signals`, `summary`,
`availability:"not_checked"`, `completeness` and `details`. Private schedule and calendar
metadata appears once in `member.details`; event-type `details` retains the required
`{schedules:[],calendars:[]}` container for compatibility. Use the member's detail for repairs.
The redundant `event_enablement` signal is no longer emitted; its published enum value
remains compatible with older responses. Read the independent `enablement` axis instead:
inactive events are `disabled`, while active hidden events remain `enabled` because their
direct booking link still works. Disabled is independent of configuration blockers.

The team response is `{organizationId,members:{data,nextCursor},eventTypes:{data,nextCursor}}`.
Member items contain `memberId`, `displayName`, `summary`, `completeness`, `evaluatedAt`,
`reasonCodes` and `fixKinds`. Event items replace member identity/name with `eventTypeId`,
`enablement` and `activation`. Repair kinds are `edit_event`, `ask_member` and `retry_summary`;
member-owned calendar and schedule repairs require the member to act.

Each self signal is `{id,state,reasonCode,checkedAt,ownerKind,fixKind}`. Its state is:

| State | Meaning |
|---|---|
| `satisfied` | The condition passed at `checkedAt`; available slots are not promised. |
| `not_applicable` | Successfully confirmed that this check does not apply. |
| `configuration_blocker` | A known configuration gap needs repair. |
| `dependency_unavailable` | Selected conflict-calendar data is unsafe or unavailable. |
| `not_checked` | The check is unknown or unsupported; `checkedAt` is null. |
| `check_failed` | A read or evaluation was attempted but failed; `checkedAt` is the attempt time. |

Unknown and failed required checks set `completeness:"partial"`; they never imply passed
checks or no slots. `slot_observation` always remains `not_checked` and is excluded from
configuration completeness. Each selected Google calendar is judged separately: explicit
sync errors or inactive connections take precedence as `calendar_attention_required`;
otherwise a missing successful timestamp or snapshot uses `sync_not_ready`. Other unsafe
cached-sync facts use `calendar_attention_required`. Across selected calendars, unexpected
evaluation failures remain `check_failed`; otherwise `calendar_attention_required` takes
precedence over `sync_not_ready`. One selected-sync signal reports one cause and repair.
Team summaries collapse these into the single coarse `calendar_attention_required` reason.
Neither a missing timestamp nor a reset snapshot proves that synchronization was never tried.

Both routes use the common open `Error` schema: `400 invalid_request` for malformed/unknown
query fields (`invalid_limit` or `invalid_cursor` for service-level pagination validation)
and `500 internal_error` for unexpected failures that prevent a safe response. The self read
uses `401 unauthorized` for missing or invalid credentials, `403 readiness_access_denied`
for an authenticated caller without access, and `429 rate_limited` for credential throttling.
The team read refuses any Authorization header before credential resolution and uses only
`403 team_management_access_denied` for every access denial, including missing or invalid
sessions, without a `WWW-Authenticate` challenge. Dependency evaluation failures that can be safely
represented inside an authorized item use `check_failed` in a successful response instead.

Pages default to 50 items and accept `limit=1..100`. Pass the member page’s `nextCursor` as
`memberCursor` and the event-type page’s `nextCursor` as `eventTypeCursor`; cursors are UUIDs.
The self read has only an event-type page. Each returned item has its own completeness and
check result; a page is not evidence that unreturned members or events passed.

## Public endpoints

Booking pages and invitee links work without credentials. The web app serves them at the
root, `/{handle}` and `/{handle}/{slug}`, and the invitee's page at `/booking`:

- `/api/v1/public/{handle}`: the host's page, their name and bookable personal event types in
  the order they arranged them (404 `host_not_found`).
- `/api/v1/public/{handle}/{slug}` (event page, `/slots`, `/bookings`) for personal event types.
- `/api/v1/bookings/manage` (`GET` shows the booking with its event type and hosts' names,
  and, for a token from a reschedule request email, what became of that request;
  `GET …/slots` the times it can move to, `POST …/cancel`, `POST …/reschedule`)
  with the invitee's secret in the `X-Manage-Token` header. Invitee links carry it in the URL
  fragment, `https://<app>/booking#token=<token>`, which browsers never send to servers or in
  `Referer`; the web app reads it and sends the header. A missing, malformed or unknown token
  gets the same 404 `booking_not_found`. Only the token's SHA-256 is stored, so it is returned
  once, when the booking is made (and with the new booking after an invitee reschedule).
  `…/slots` ignores the booking itself, as rescheduling does, so it offers times that overlap
  the current one; a booking that cannot move answers 409 as a reschedule would
  (`booking_cancelled`, `booking_in_past`, `event_type_unavailable`). Like every manage
  endpoint it acts on the booking the token opens (below): with an email's token, the latest
  of the reschedule chain.

Two kinds of manage token are accepted, alike in shape (43 base64url characters) and
everywhere a token is taken, REST and MCP:

- **The booking's own token**, the `manageToken` the create (or reschedule) response
  returned. An invitee reschedule leaves it with the old, cancelled booking: cancelling or
  rescheduling with it gets 409 `booking_cancelled`. A host reschedule instead transfers
  its hash to the successor, clearing it on the predecessor in the same transaction, so
  the invitee's existing link opens the new booking without exposing a secret to the host.
- **An email's token**, from the manage links in the invitee's booking emails; each email
  carries its own ([Notifications and background jobs](/docs/notifications#which-booking-a-token-opens)). It
  follows the meeting: after a reschedule it opens the booking that replaced it (the latest
  of the chain), and cancels or reschedules that one.

Invitee rescheduling is limited to five moves across the entire booking chain by default.
`BOOKING_MAX_INVITEE_RESCHEDULES` accepts an integer at least zero; zero disables invitee
rescheduling. Reaching the limit returns `409 booking_reschedule_limit`, with guidance to
contact the host. New response tokens and older email links share the same budget.
Authenticated host moves do not consume this budget and remain available after it is
spent; cancellation remains available too.

A booking can also carry invitee [change deadlines](/docs/change-deadlines). At or after
its effective reschedule deadline (the earlier of its reschedule and cancel deadline
instants, ignoring null settings), managed slot lookup and rescheduling return
`409 booking_reschedule_deadline_passed`; at or after its cancel deadline, managed
cancellation returns `409 booking_cancel_deadline_passed`. Both mean contact the host.
`404 booking_not_found`, `409 booking_cancelled` and `409 booking_in_past` take precedence.
`GET /api/v1/bookings/manage` reports the deadlines as `changeDeadlines.rescheduleBy` and
`changeDeadlines.cancelBy` (ISO instants, or `null` for none). `rescheduleBy` includes the
cancel limit and is null only if both settings are null. Authenticated host moves and
cancellations are not limited by them.

After a cancellation, any token still shows the booking (status `cancelled`); cancelling
again or rescheduling gets 409 `booking_cancelled`. A token stops working only when its
booking is deleted. Responses never contain an email's token. With an email's token, a
cancel or reschedule that keeps finding the meeting rescheduled again while it waits gets
409 `booking_changed`; trying again is safe.

The web manage page immediately reads once more when it receives a cancelled booking
without a conference: a reschedule may have committed between token resolution and booking
hydration. That read uses the same token and the successor rules above. Its result is final
for that transition, including a cancelled successor or the same cancelled booking; failure
keeps the first snapshot. It never automatically repeats a write or starts a polling loop.

They are rate limited per client (`TRUSTED_PROXIES` decides which address that is; IPv6
clients count per /64 network, since one subscriber usually has a whole /64): 120 requests a
minute for host and event pages and for slots (the manage link's slots included), 10 for
creating bookings, 30 for the other manage endpoints;
beyond that 429 `rate_limited` with `Retry-After`, decided before the request body is read
(only a `Content-Length` over the body limit is refused first). The counters live in each server process's memory, so with several instances a client gets that budget once per instance; a shared store
comes with multi-instance deployments.

### Public group-seat availability

Public `Slot` responses add optional `seatsRemaining` and `capacity` integers for
internally configured group event types. Individual slots keep their existing shape.
Full and unusable group occurrences are omitted. Counts are aggregate snapshots, not
reservations, and never include attendee identities or support mailbox lookup. A last-seat
race still uses the existing `slot_taken` error and idempotency behavior. Existing
occurrences use their pinned resources; new ones use current availability and limits.
Group configuration through REST, MCP, CLI and the editor remains unavailable.

Group-seat invitee moves through `POST /api/v1/bookings/manage/reschedule` require
an `Idempotency-Key` header. Reuse the same key and request after a lost response;
an exact replay returns the same successor without recovering its manage token.
The public page retains this key while retrying the same move. The managed slot
picker currently lists new available occurrences only, without group seat counts.

### Host rescheduling

Authenticated hosts use `GET /api/v1/bookings/{id}/slots?start=…&end=…` to find a new time,
then `POST /api/v1/bookings/{id}/reschedule` with a strict `{ "start": "…" }` body.
Both require the caller to host that booking in the caller's acting organization, with the
same authorization and service layer as MCP `reschedule_booking({bookingId,start})`.
Slot lookup ignores the booking's own busy time and checks all original hosts; it uses
the same range bounds as invitee slot lookup. Authenticated host requests have separate
per-user limits: 120 slot lookups and 30 reschedules per minute, shared by all of the user's
sessions and API keys across organizations and addresses. Invitee traffic from the same
address does not consume these budgets. API-key limits also apply. Host limits run after
authentication and before the request body is read; exceeding one returns 429 `rate_limited`
with `Retry-After`. Like the invitee limits, their counters are per server process.

Host moves always return `{ booking, manageToken: null }`. No invitee token is minted or
revealed: the existing booking-token hash moves to the successor, and per-email tokens
continue to follow the reschedule chain. Repeated host moves preserve those links; a later
invitee move still rotates the booking token as described above. Notifications and origin
attribution use the same transactional reschedule behavior as invitee moves. The web admin
booking detail uses these public endpoints.

A slots request may span at most 62 days, and its bookable part (from now plus the event
type's minimum notice to the end of its booking window) at most 20 000 possible start times at
the event type's slot step: about 13 days with 1-minute steps, any 62 days with 30-minute
steps. Beyond either, 400 `range_too_long`; a range with no bookable part returns no slots.

### Reserved handles

Because booking pages share the root with the web app, the API and static files, some names
can never be a handle: every top-level path the app or the server answers (`app`, `api`,
`assets`, `booking`, `sign-in`, `event-types`, `favicon.ico`, …) and pages people expect from
the product itself (`support`, `security`, `pricing`, `status`, …). The list is
`RESERVED_NAMES` in [`packages/core/src/reserved.ts`](https://github.com/hourmere/hourmere/blob/main/packages/core/src/reserved.ts), compared case-insensitively. Setting one
as a handle (`PUT /api/v1/profile`) is refused with 400 `handle_reserved`, and personal
organization slugs never take one (`Admin` becomes `admin-user`). `route` is refused as a new
or changed handle too, in any letter case (400 `handle_reserved`), although it is not in that
list: a profile that already has the handle `route` keeps it, its pages stay served, and its
owner can keep saving the profile with it. Once changed, it cannot be set again. A handle
stored before its name was reserved is not served: its host page, event pages, slots and bookings answer 404 as
if it did not exist (agents' MCP tools too), so nobody keeps a page at a path the app now
uses. Its owner keeps the profile, and must pick a new handle the next time they save it.
Existing bookings stay reachable through their manage links, which do not involve the handle.


### Microsoft Teams locations

Event-type `location` and `locations` accept the additive kind `microsoft_teams`.
Use `{"kind":"microsoft_teams"}` for `location` and add an `id` for each option in
`locations`. Only a single assigned host with an active Microsoft writeback destination
can use it. Enabling it, changing the assigned host, reactivating it, or duplicating the
event type requires the assigned host's signed-in session and existing edit permission.
REST returns `403 microsoft_teams_host_session_required` if that session is missing.
MCP and CLI return the same error code. With Microsoft Calendar disabled on the instance,
Teams slot and booking requests return `409 location_unavailable` in REST and the same
domain error in MCP and CLI.

Public event metadata exposes the kind and normal option metadata. Authorized booking
responses may add `location.status` and `location.url` for Teams. Known statuses are
`join_url_pending`, `ready`, `teams_unavailable` and `writeback_failed`. Clients must tolerate additional
statuses and the absence of either field. A Teams join URL requires host access or the
invitee’s booking capability. A team-administration detail may expose the kind alone.
See [Microsoft Teams setup and availability](/docs/microsoft-calendar#add-microsoft-teams-to-an-event-type).

### Legacy event location updates

Protected event-type `location` remains a read/write compatibility projection of the
effective default. Echoing the current value preserves every option and its identity.
A different value can edit a single unlabelled option: the ID survives settings edits,
while changing the kind or recreating a cleared option allocates a new ID. A changed
value (including null) for multiple or labelled options returns HTTP 409
`location_options_conflict`, with guidance to use `locations`. MCP `update_event_type`
returns the same domain code. REST, MCP and CLI now accept complete `locations` lists.
Omission preserves the list; `null` clears it. Do not supply both location fields.
All transports use the shared validation and conflict rules. See
[meeting location choices](/docs/location-choices) for settings and examples.

The phone compatibility value `{kind:"phone",askInvitee:true}` can be read and written
back unchanged through REST/MCP. Creating or changing this legacy field to `askInvitee`
returns `400 invalid_location`; configure collection through `locations` instead.
`EventType.location` retains its published discriminated `oneOf` shape. The editor omits
unchanged locations, preserving configurations created through other interfaces.

Public discovery adds `locations` with only `id`, `kind`, optional `label`, `isDefault`
and `askInvitee`; no host contact details or connection information are exposed. Booking
creation accepts optional `locationOptionId` (omission uses the effective default) and
`inviteePhone` for a selected `askInvitee` phone option. The number must start with `+` and contain 7–15 digits including the country code;
spaces, parentheses, dots and hyphens are accepted and removed before storage in E.164 form.
Unknown/removed choices return `400 invalid_location_choice`; invalid or missing collected
phone returns `400 invalid_invitee_phone`. Unavailable selected automatic conference
locations return `409 location_unavailable`, without exposing provider details. Explicit
selection and phone participate in idempotency fingerprints. Reschedule inputs do not
accept either field: the original choice and resolved details are preserved.

## Retries

`POST /api/v1/public/{handle}/{slug}/bookings` accepts an `Idempotency-Key` header (1–255
printable ASCII characters). A retry with the same key and the same request returns the
original booking with 200 instead of booking again; its `manageToken` is null, because the
secret is not stored and cannot be returned twice. The same key with a different request is
refused with 409 `idempotency_key_reused`. Keys are scoped to the organization and the
caller's API key, and all anonymous callers share one scope, so they must be random (e.g. a
UUIDv4), never derived from the request.

A replay never sends the booking emails a second time: they are queued only in the
transaction that creates the booking.

Invitee rescheduling is not idempotent: it cancels the booking and creates a new one with a
new manage token, so retrying it with the booking's own token after a lost response gets 409
`booking_cancelled`. The invitee does not lose access: the reschedule email carries a new
link, and links in earlier emails follow the meeting to the new booking. (So a retry with
an email's token would move the meeting again; clients must not resubmit it on their own.)
Host rescheduling is also not idempotent, but returns no token; retrying the predecessor
booking ID gets `booking_cancelled`. Inspect host booking history and `rescheduledFromId`
after a lost response before deciding to move the successor.

### Team booking links

Individual, collective and explicitly activated round-robin team event types have a public page at `/team/{teamSlug}/{slug}`. The matching
API is `GET /api/v1/public/teams/{handle}/{slug}`, with `/slots` and `POST /bookings` suffixes
as on personal pages; `handle` here is the organization slug in its exact stored case.
Organization slug uniqueness is case-insensitive. New and edited team slugs are lowercase,
and links to legacy slugs still use the stored case. Event type slugs remain lowercase.
Team slugs are 1–64 ASCII letters, digits or inner hyphens and may not be reserved names.

The event response includes `team: { name, slug }` in addition to its host and the usual
public fields. Personal organizations and personal event types cannot be reached through
this namespace. Only active, non-deleted types with valid, verified team members as hosts
are served: `individual` types have one assigned host, while `collective` types require all
two to eight assigned hosts to be available for the complete interval. Collective hosts use
their current default schedules; see [collective scheduling](/docs/collective-scheduling) for
configuration, concurrency and rescheduling rules. Round-robin types offer the union of
currently eligible hosts and assign one available host in a durable equal rotation. Legacy
and newly saved round-robin pools need explicit activation; ordinary metadata saves never
activate them. Round-robin event metadata omits `host.timeZone`; invitees view slots in
their own zone. Booking results include only safe assigned-host name/time zone. A pool edit
committed while a booking waits returns retryable `409 booking_changed` when the event
still exists; fetch current availability before retrying. See
[round-robin scheduling](/docs/round-robin-scheduling) for activation, fairness and failure rules.
Team bookings use the same availability rules, locks, idempotency scope, notifications and
manage links as personal bookings.

### Unlisted event types

Event type writes accept `isHidden` (default `false`). A hidden event type is omitted from
the host's public event list, while its direct page, slots and booking endpoints continue to
work when it is active. Anyone who knows or guesses the link can book it; hiding is not
authentication or access control. The editor offers an optional random slug suffix to make
a link less guessable; applying it changes the URL and never adds access control. Inactive
or deleted event types remain unbookable.
Authenticated REST and MCP catalog reads retain hidden configurations and their `isHidden`
flag so owners and authorized team members can manage them.

### Additional guest recipients

Event types default `allowGuests` to false. Only the personal owner or a team owner/admin
can enable it. Public personal/team detail and authenticated event-type detail/catalog
report the flag. Sending nonempty `guests` while it is off returns `400 guests_not_allowed`
from both REST and MCP, without creating a booking or email jobs. The maximum remains ten
after opt-in. A settings change is serialized with booking approval; idempotent replays
of committed bookings and existing attendees on reschedule/cancel remain intact.

### Organization webhooks

`/api/v1/webhooks` configuration and delivery metadata require a current verified owner/admin
of the acting organization. Ordinary hosts cannot inspect organization-wide outbound
events. Creation/rotation reveal a signing secret once; lists never recover it. Destinations
are immutable HTTPS public DNS URLs by default. Self-hosted operators may explicitly
allow private HTTP(S) host/IP/CIDR and port destinations with `WEBHOOK_PRIVATE_TARGETS`;
Hourmere Cloud must never set it. Saving and updating endpoint settings rechecks URL policy
without DNS lookups or verification requests, and gives the same safe refusal regardless
of internal hostname existence. A PATCH containing only `isActive: false` can pause an
endpoint even after its allowlist entry is removed; all other updates recheck the policy.
Every actual send re-resolves all addresses against the current policy and pins a validated
address to the socket. Accepted configuration does not establish receiver availability.
The instance must explicitly enable new captures; no historical bookings are backfilled.
See [Booking webhooks](/docs/webhooks) for the payload, signed headers, retention and delivery contract.

### Automatic Google Meet

The optional event-type input `location: {kind:"google_meet",autoCreate:true}` explicitly enables per-booking provisioning when the instance and selected owned calendar support it. Label-only existing input is unchanged. Collective opt-ins require an authenticated `conferenceOrganizer: {userId}` from their required hosts; individual and round-robin types use their actual host/winner and reject a fixed selection. Unsupported configurations return `automatic_meet_disabled`, `automatic_meet_unavailable` or `invalid_conference_organizer`. Protected booking details add optional bounded `conference` state; catalogs expose no join URL. The current verified pinned organizer can POST an empty strict JSON object to `/api/v1/bookings/{id}/conference/retry` for safe reconciliation. It never overrides an ambiguous create or switches the pinned destination. See [Automatic Google Meet](/docs/automatic-google-meet) for ready-gated invitations, cancellation and retry limits.

`conference.status="failed"` with `conference.errorCode="conference_pending_timeout"`
means Google still reported pending when the bounded provisioning poll budget expired;
`provider_unavailable` identifies a provider/transport failure instead. This is booking
state in a successful protected read, not a new HTTP error status. Explicit host retry
restarts a bounded reconciliation budget with the same event/request UUID and only polls
an acknowledged PATCH; it cannot force Google to restart a stuck pending request. A fresh
UUID is reserved for a known provider `conference_failed` or the documented operator repair.

Authenticated host reads alone include optional caller-only `calendarCopy` and `conferenceCanRetry`.
`POST /api/v1/bookings/{id}/calendar-copy/retry` takes an empty strict object, rechecks original
host/current verified membership, and reconciles the immutable target. Unconfigured targets
cannot be bound later. Public/manage responses never expose these fields or invitation snapshots.

## Event-type booking limits

Event-type reads and create/update inputs expose nullable `maxBookingsPerDay`,
`maxBookingsPerWeek` and `maxBookingsPerMonth`. Each set value must be an integer from
1 to 1000. Creation defaults omitted fields to null; PATCH preserves omitted fields
and uses explicit null to clear a ceiling. The merged configuration must satisfy
day ≤ week, week ≤ month and day ≤ month for each configured pair. Wrong JSON types
or fractional numbers return `400 invalid_request`; integer bounds and inconsistent
combinations return `400 invalid_event_type`, through the shared service validation
used by MCP and CLI. These fields are additive in `/api/v1`;
clients must continue tolerating unknown response properties. See
[booking limits](/docs/booking-limits) for period boundaries and counting semantics.

## Event-type change deadlines

Event-type reads and create/update inputs expose nullable `rescheduleCutoffMinutes` and
`cancelCutoffMinutes`. Each set value must be an integer from 1 to 525600. Creation
defaults omitted fields to null; PATCH preserves omitted fields and uses explicit null to
clear a deadline. Wrong JSON types, fractions and out-of-range values return
`400 invalid_request`. Each booking keeps the values that applied when it was booked, so a
later PATCH never changes existing bookings. These fields are additive in `/api/v1`. See
[reschedule and cancel deadlines](/docs/change-deadlines) for the rules.

### Group booking fields and privacy

Event-type configuration adds `bookingMode` (`individual` or `group`) and nullable
`groupCapacity` (2–100 for group mode). Authenticated booking projections add optional
`groupSlotId` for group seats. Clients must tolerate absent additive fields on older
servers. Each booking still represents one independent seat. The occurrence attendee
endpoint returns private names, email addresses, answers, status and no-show metadata
only after host/current-membership authorization; non-host team owners/admins require
a browser session. Public and invitee-management reads never return the roster.
See [group events](https://hourmere.com/docs/group-events) for operations and constraints.

Occurrence attendee lists default to confirmed seats (`status=active`); request
`status=cancelled` or `status=all` for retained cancellation history. Lists are bounded
by `limit` (1–100, default 25) and `offset` (0–10000, default 0), returning
`pagination: {limit, offset, hasMore}`. REST query parameters and MCP/CLI JSON inputs
share these rules. Each page is a snapshot, ordered by creation time and booking ID;
concurrent changes can move records between requests. Switching an event type back to
individual mode requires both `bookingMode: "individual"` and `groupCapacity: null`
in the same update because omitted fields retain their saved values.

Attendee pagination stops at offset 10000; `hasMore` indicates another permitted page,
not whether older retained history exists beyond that bound.

中文：名单翻页最多到偏移量 10000；`hasMore` 表示还有可请求的下一页，
不保证该范围之外没有保留的历史记录。

## Public meeting polls

Public meeting-poll REST operations use POST bodies at `/api/v1/public/meeting-polls/`
(`read`, `enroll`, `recover`, `verify`, `vote`, `withdraw`, `reminder-opt-out`). They are
available without a feature switch or login; any supplied API key must still be valid and
have the operation's scope. Capabilities never belong in query strings or paths. Responses
are private/no-store, no-referrer and noindex. Recovery accepts `pollId` and `email` without
requiring a valid capability and answers uniform 202, including unknown IDs/mailboxes.
Enrollment answers uniform 202 except poll-level closure/capacity and request limits.
Public reads reveal only the holder's ballot. Aggregate visibility also exposes counts to
verified voters who are still participating, with no roster. Public capability reads do not
verify a mailbox. See [host REST operations](/docs/rest#manage-meeting-polls) for management.

中文：公开投票 REST 接口均使用 POST 正文，无需开启开关或登录。提供 API 密钥时仍会验证
密钥的有效性和权限。凭证不可放入路径或查询参数。找回仅需 `pollId` 和 `email`，遇到未知
投票或邮箱也统一返回 202。读取不会验证邮箱，只返回持有者自己的选票。共享汇总模式仅向
已验证且仍在参与的投票人提供票数，不提供名单。主持人操作见[管理投票的 REST 接口](/docs/rest#manage-meeting-polls)。
