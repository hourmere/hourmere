[API conventions](https://hourmere.com/docs/api-conventions).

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

### Validation error fields

An optional `field` string identifies a stable validation field name. Known values are
`successRedirect`, `successRedirect.url`, `successRedirect.parameters`,
`successRedirect.includeInviteePersonalData`, `successRedirect.allowEmbedParent`, `recurrence` and
`responses.<questionId>` for a rejected routed booking answer.
New values may appear within `/api/v1`; clients must ignore unknown values and fall back
to the error code and optional message. The published schema is an open string, not a
closed enum. The field may be absent, including when talking to older servers.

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
[API keys](https://hourmere.com/docs/api-keys) for operation tables generated from the shared code registry and
the creation contract. New operations need explicit classification; GET/read-only hints
do not grant scoped access.

Stop every old web/all/worker and other old key-authenticating process before migrating,
then restart all roles with the new code before using scoped keys. Never run old and new
servers side by side once scoped keys exist: old code treats them as full access. Use the
supported backup/restore procedure for rollback.

The original inviter must still belong to the invitation's team. If they have left or
been removed, explicit resend (including exact replay) and expired-row replacement return
HTTP 409 `INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION` without renewing or replacing
the invitation. A current owner/admin must use the invite form to create a fresh invitation
in their own name, canceling any old unexpired pending invitation first.
Demotion while retaining membership does not invalidate an invitation. The generation's
authorizing administrator does not replace this original-inviter validity requirement.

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

Rows with `invalidReason: "inviter_left"` show **No longer valid** and explain that a current
owner/admin must cancel the old invitation and send a fresh invitation using the invite form.
Resend and the expired-row replacement action are unavailable for these rows;
cancellation remains available.

These session webhook compatibility rows mirror the canonical documentation for repository readers.

| Request and supplied expectation | Previous response | Current response |
|---|---|---|
| Session webhook writes: missing or malformed expected ID | 2xx success (header ignored) | 409 `organization_context_changed`, matching session event-type writes |
| Session webhook writes: ordinary member of the expected current team | 403 `insufficient_role` | 403 `team_management_access_denied` |
| Session webhook writes and reads with the optional header: the expected team differs from the current space | Header ignored; request used the current organization | 409 `organization_context_changed` when the caller still owns/administers the expected team, otherwise uniform 403 `team_management_access_denied` |
| Session webhook writes: the caller's own expected personal organization differs from the current space | 2xx success (header ignored; request used the current organization) | 409 `organization_context_changed` |
| Session webhook reads: malformed expected ID or a different expected personal organization | 200 (header ignored) | 403 `team_management_access_denied` |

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
See the [REST quickstart](https://hourmere.com/docs/rest#read-team-single-sign-on-configuration)
and [operation contracts](sso.md#proposed-rest-mcp-and-cli-contracts).

中文：读取提供方与策略需要当前团队所有者或管理员权限。强制 SSO 的团队还要求浏览器证明，
或密钥的有效委托。SSO 写入仅接受同源浏览器会话，须提供目标团队的
`X-Expected-Organization-Id` 并省略 `Authorization`。如需新鲜证明，在同一浏览器完成后
用原输入及 `proofAttemptId` 重试。两种协议默认开启，关闭协议时已有强制策略继续生效。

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

### Team deletion

`ACCOUNT_DELETION_ENABLED` defaults to off for both accounts and teams. This release
supports testing requests and recovery only. **No purge worker runs yet.** The native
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
恢复团队后请重新登录、连接服务、邀请成员并发布。已取消的会议不会恢复。本版本尚未执行最终清除。
