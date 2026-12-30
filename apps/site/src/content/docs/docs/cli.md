---
title: Command-line client
description: Use API-key booking tools from a terminal.
---

The standalone CLI supports Node.js 22 or later; repository development still uses Node.js 26.
It calls the existing stateless MCP tools at `/mcp` for API-key users, using Node's built-in
HTTP client with no additional dependencies. The `export` command obtains a bounded MCP
download pointer and streams the CSV from REST to a file or stdout; CSV rows are never
returned in the MCP tool result. This is for personal bookings; team exports require the
verified owner/admin browser session. Failed downloads report the API error code and remove
an output file created by this invocation. See [CSV booking export](/docs/booking-export).
This preserves the key's organization, permissions, idempotency scope and `mcp` audit source,
including host rescheduling, without introducing another booking API.

Run it from a source checkout:

```sh
export HOURMERE_URL=https://hourmere.example.com
# Supply HOURMERE_API_KEY from your secret manager or an existing private environment.
npm run --silent cli -- whoami
npm run --silent cli -- catalog
npm run --silent cli -- --help
```

Install the standalone **`@hourmere/cli`** package from npm once published; until then,
use the source commands above. Install with `npm install --global @hourmere/cli` and use
`hourmere whoami`, `hourmere --help` and `hourmere --version`. See the
[npm README](https://github.com/hourmere/hourmere/blob/main/tools/cli/README.md) and [release procedure](https://github.com/hourmere/hourmere/blob/main/docs/releasing.md) for the tarball
checks and owner approval requirements.

The CLI cannot create or revoke API keys. Sign in to the web app, open `/app/api-keys`,
choose the intended organization and a scope, then create and privately copy the key.
**Bookings** (`bookings`, the web default) is recommended for AI booking agents;
**Read** (`read`) suits analytics/reporting and cannot book, move, cancel or retry bookings.
**Full account access** (`full`) also permits event-type and notification configuration changes;
choose it only for trusted software. Legacy keys retain `full`. Scope cannot be edited:
use **Create replacement**, update the client and revoke the old key. `whoami` returns
`apiKeyScope`; [API keys](/docs/api-keys#operation-reference) lists each command's allowed
scopes in a table generated from the authorization code. MCP discovery is filtered by scope;
a disallowed command reports `insufficient_scope` on stderr and exits **1**.

The CLI reads only
`HOURMERE_URL` and `HOURMERE_API_KEY`; it does not load `.env`, browser sessions or stored
credentials. Do not put a key into shell history. `--url ORIGIN` overrides `HOURMERE_URL`.
Use an HTTPS origin with no credentials, path, query or fragment. HTTP is accepted only for
`localhost`, `127.0.0.1` or `[::1]` development instances. Redirects are refused before a key
can be forwarded. Requests time out after 30 seconds and are never automatically retried.

For `hourmere one-time-links create|list|revoke`, see
[one-time booking links](/docs/one-time-links). Creation prints its private URL once to
stdout and refuses `--output`; list/revoke use metadata IDs without the booking token.
Create/revoke require `bookings` or `full` API key scope, while listing allows `read` or `full`.

## Read team single sign-on configuration

Use a `read` or `full` API key created for the team by a current, verified owner or
administrator. These commands use the key's organization.

```sh
printf '%s\n' '{"limit":10}' | hourmere sso providers list --input -
hourmere sso policy
```

The provider list returns `data` and `nextCursor`. Pass a non-null `nextCursor` as
`cursor` in a later JSON input for the same team. The optional `limit` accepts 1–100
and defaults to 50. The policy command uses an empty input object. Results omit
provider secrets, raw metadata and identity claims.

OIDC and SAML are on by default. The server operator can turn either protocol off with
`SSO_OIDC_ENABLED=false` or `SSO_SAML_ENABLED=false`. Both commands remain available with either
or both protocol settings off. Stored enforcement still applies. If the team requires SSO,
bind an SSO delegation to the key in the credential's team space under **API keys**,
using fresh SSO verification. A missing, expired or suspended delegation causes the
CLI to report `sso_required` on stderr and exit **1**. A delegation lasts up to 30 days.
Use the browser for all SSO setup and recovery.
See [single sign-on](/docs/sso) for the instance settings and their effects.

中文：当前团队所有者或管理员可用团队的 `read` 或 `full` 密钥读取提供方和策略。
两种协议默认开启，关闭后仍可用这两个命令读取。已强制 SSO 的团队要求密钥具有有效委托，
否则 CLI 会向标准错误输出 `sso_required` 并以状态码 **1** 退出。请在浏览器绑定委托、
配置 SSO 或恢复访问。

## Commands and JSON arguments

Arguments are the corresponding [MCP tool's](/docs/mcp#tools) JSON object. Supply them with
`--input FILE` or `--input -` for standard input. No input means `{}`. Secrets and attendee
data need not appear in process arguments or shell history. Input files must be regular
files (symlinks are refused); input is limited to slightly less than 2 MiB to leave room
for the MCP envelope. The server enforces the tool's full schema and domain rules.

| Command | Tool | Arguments |
|---|---|---|
| `audit-log list` | `list_audit_events` | optional `from`, `to`, `actorType`, `actorId`, `action`, `limit`, `cursor`; requires `full`; [audit log](/docs/audit-log) |
| `audit-log settings` | `get_audit_log_settings` | `{}`; requires `full` |
| `audit-log set-retention` | `set_audit_log_settings` | `retention` and, for `days`, `retentionDays`; requires `full` and owner |
| `branding get` | `get_branding` | `{}`; requires `read` or `full` |
| `branding set` | `set_branding` | optional `brandPrimaryColor` (`#RRGGBB`), `brandLogo` (uploaded hash); `null` clears; requires `full` |
| `branding upload` | REST `POST /api/v1/branding/logo` | `--file FILE --content-type image/png` (also `image/jpeg`, `image/webp`); requires `full` |
| `polls create` | `create_meeting_poll` | [See inputs](#manage-meeting-polls) |
| `polls list` | `list_meeting_polls` | optional `limit`, `after`. See [poll input rules](#manage-meeting-polls). |
| `polls get` | `get_meeting_poll` | `id` |
| `polls results` | `get_meeting_poll_results` | `id` |
| `polls invite` | `invite_meeting_poll_voters` | [See inputs](#manage-meeting-polls) |
| `polls resend-invitation` | `resend_meeting_poll_invitation` | [See inputs](#manage-meeting-polls) |
| `polls remove-voter` | `remove_meeting_poll_voter` | [See inputs](#manage-meeting-polls) |
| `polls remove-unverified` | `remove_unverified_meeting_poll_voters` | [See inputs](#manage-meeting-polls) |
| `polls rotate-link` | `rotate_meeting_poll_link` | [See inputs](#manage-meeting-polls) |
| `polls close` | `close_meeting_poll` | [See inputs](#manage-meeting-polls) |
| `polls cancel` | `cancel_meeting_poll` | [See inputs](#manage-meeting-polls) |
| `polls delete` | `delete_meeting_poll` | [See inputs](#manage-meeting-polls) |
| `polls finalize` | `finalize_meeting_poll` | `id`, `slotId`, `bookerVoterId`, `attendeeVoterIds`, `expectedResultsRevision`, `expectedBallotRevisions`, `acknowledgeConditional`, `idempotencyKey` and optional `locationOptionId` |
| `booking-handoff offer` | `read_booking_handoff_offer` | Requires [handoff to be enabled](/docs/booking-handoffs). Private recipient `token` via `--input -`. Allows `read`, `bookings` or `full`. |
| `booking-handoff answer` | `answer_booking_handoff_offer` | Requires [handoff to be enabled](/docs/booking-handoffs). Private recipient `token`, reviewed `version` and `decision` (`accept` or `decline`) via `--input -`. Requires `bookings` or `full`. |
| `whoami` | `whoami` | `{}` |
| [`entitlements`](/docs/cloud-plans) | `get_organization_entitlements` | `{}` |
| `sso providers list` | `list_sso_providers` | optional `limit` and `cursor`; [team SSO access](#read-team-single-sign-on-configuration) |
| `sso policy` | `get_sso_policy` | `{}`; [team SSO access](#read-team-single-sign-on-configuration) |
| `profile` | `get_profile` | `{}` |
| `update-profile` | `update_profile` | `{"handle":"ada","timeZone":"Asia/Shanghai","locale":"en","clock":"24h","weekStart":"monday"}` |
| `catalog` | `list_event_types` | optional `limit`, `after` |
| `event` | `get_event_type` | `id` from `catalog` |
| `create-event` | `create_event_type` | `slug`, `title`, `durationMinutes`; optional `allowedDurationsMinutes` and other event-type fields |
| `duplicate-event` | `duplicate_event_type` | `id` of the event type to copy |
| `update-event` | `update_event_type` | `id` beside the changed event-type fields, including optional `durationMinutes`, `allowedDurationsMinutes` |
| `set-event-notifications` | `set_event_type_notifications` | `id`, complete `notifications` (`reminders` and `followUps`); `full` scope required |
| `schedules` | `list_schedules` | optional `limit`, `after` |
| `schedule` | `get_schedule` | `id` from `schedules` |
| `slots` | `find_available_slots` | `handle` or `teamSlug`, `slug`, `timeZone`, `startDate`, `endDate`; optional `durationMinutes`, `maxSlots`, `after` |
| `series preview` | `preview_booking_series` | `handle` or `teamSlug`, `slug`, `firstLocalStart`, `rule`; optional `durationMinutes`; [series preview](#preview-a-booking-series) |
| `series book` | `create_booking_series` | preview inputs, `expectedPreview`, `invitee`, `idempotencyKey`; [book a series](#book-a-series) |
| `series list` | `list_booking_series` | optional `limit` and `after`; [read booking series](#read-booking-series) |
| `series get` | `get_booking_series` | `seriesId` or `seriesManageToken` in JSON; [read booking series](#read-booking-series) |
| `series cancel` | `cancel_booking_series` | `seriesId` or `seriesManageToken`, `scope`, `expectedRevision`, `idempotencyKey`; [cancel a booking series](#cancel-a-booking-series) |
| `troubleshoot-availability` | `troubleshoot_availability` | `eventTypeId`, `date`; optional `timeZone`, `durationMinutes` |
| `open-time-snippet` | `generate_open_time_snippet` | exactly one of `eventTypeId`, `slug`; `from`, `to`; optional `count`, `locale`, `displayTimeZone`, `durationMinutes` |
| `book` | `create_booking` | `handle` or `teamSlug`, `slug`, `start`, `invitee`, **`idempotencyKey`**; optional `durationMinutes`, `responses`, `guests` |
| `list` | `list_bookings` | optional `from`, `to`, `status` (`cancelled` for the cancelled view), `q` (search), `order`, `limit`, `cursor` |
| `booking` | `get_booking` | `bookingId`; single hosted booking in the key's organization; accepts `read`, `bookings` or `full` |
| `reschedule` | `reschedule_booking` | `start` and one of `bookingId`, `manageToken`, `seriesManageToken`. Series moves also require `ordinal` and `expectedRevision`. Optional `durationMinutes`. |
| `cancel` | `cancel_booking` | One of `bookingId`, `manageToken`, `seriesManageToken`. Series cancellations require `ordinal` and `expectedRevision`. Optional `reason` and invitee `rescheduleRequestId`. |
| `group-attendees` | `get_group_occurrence_attendees` | `occurrenceId`; private hosted occurrence roster |
| `cancel-group` | `cancel_group_occurrence` | `occurrenceId`; optional `reason`; cancels all active seats |
| `booking-activity` | `get_booking_activity` | `startDate`, `endDate` (inclusive `YYYY-MM-DD`, at most 90 dates), `timeZone`; requires `read` or `full` and the personal owner or a team owner/admin |
| `one-time-links create` | `create_one_time_link` | `eventTypeId`, retained random `idempotencyKey`; optional `expiresAt`, `prefill`; requires `bookings` or `full` |
| `one-time-links list` | `list_one_time_links` | `eventTypeId`; optional `limit`, `after`; requires `read` or `full` |
| `one-time-links revoke` | `revoke_one_time_link` | `eventTypeId`, `id`; requires `bookings` or `full` |
| `webhooks list` | `list_webhooks` | Empty object `{}`. Requires `read` or `full`. |
| `webhooks create` | `create_webhook` | `url`, `events` and optional `isActive`. Requires `full` and either `--output FILE` or `--json`. |
| `webhooks update` | `update_webhook` | `id` and at least one of `events` and `isActive`. Requires `full`. |
| `webhooks delete` | `delete_webhook` | `id`. Requires `full` and `--yes`. |
| `webhooks rotate-secret` | `rotate_webhook_secret` | `id` and optional `gracePeriodHours`. Requires `full` and either `--output FILE` or `--json`. |
| `webhooks end-secret-grace` | `end_webhook_secret_grace` | `id`. Requires `full`. |
| `webhooks deliveries` | `list_webhook_deliveries` | `id` and optional `after`. Requires `read` or `full`. |
| `workflows create` | `create_workflow` | `owner`, retained `idempotencyKey`, `name`, `scope`, `trigger`, `actions`; optional `enabled`, `conditions`; requires `full` |
| `workflows update` | `update_workflow` | `id`, `expectedRevision`, changed definition fields; requires `full` |
| `workflows delete` | `delete_workflow` | `id`, `expectedRevision`; requires `full` |
| `workflows preview` | `preview_workflow` | `owner`, `name`, `scope`, `trigger`, `actions`; optional `enabled`, `conditions`, synthetic `example`. Requires `full`. |
| `workflows list` | `list_workflows` | `owner` (`{"kind":"personal","id":USER_ID}` or `{"kind":"team","id":TEAM_ID}`); optional `limit`, `cursor`; requires `read` or `full` |
| `workflows get` | `get_workflow` | `id`; requires `read` or `full` |
| `workflows runs` | `list_workflow_runs` | `id`; optional `limit` (1–100, default 50) and `cursor`; requires `read` or `full`. |

`workflows list`, `workflows get` and `workflows runs` read booking workflows. See the
[workflow operating guide](https://github.com/hourmere/hourmere/blob/main/docs/workflows.md#operating-guide)
for the shared preview example and lifecycle rules. Workflows are enabled by default.
A personal key reads your personal workflows. A team key held by a current owner or admin
reads that team's workflows. With `WORKFLOWS_ENABLED=false`, reads, disable-only updates and deletion
remain available. Create, preview, enable and other edits exit `1` with `workflows_disabled`
on stderr.

`hourmere workflows runs --input history.json` reads one page of run history, newest first.
Pass `nextCursor` as `cursor` with the same workflow ID for the next page. Rows contain
metadata and aggregate outcomes, including the `workflow_disabled` skip reason. Booking IDs,
names, emails, answers and URLs are omitted from the history.

中文：`workflows runs` 接收工作流 `id` 和可选的 `limit`、`cursor`，按完成时间从新到旧返回历史。
使用同一工作流 ID，将 `nextCursor` 作为 `cursor` 读取下一页。结果包含元数据、汇总结果和
`workflow_disabled` 等跳过原因，不含预约 ID、姓名、邮箱、答案或链接。工作流默认启用。设置 `WORKFLOWS_ENABLED=false` 后，
仍可读取、仅停用或删除工作流，其他操作以状态码 `1` 退出，并在标准错误输出 `workflows_disabled`。

`hourmere workflows preview --input candidate.json` reads the preview request from a file.
Use `--input -` or pipe JSON on stdin to preview the same candidate. The response
contains synthetic match reasons, email samples and static limits.

中文：`workflows preview` 从 `--input FILE` 指定的文件或标准输入读取候选定义。
结果仅包含合成示例的匹配状态、邮件样本和静态额度。工作流暂停时无法预览。

`catalog` includes the key's visible team and personal configurations. Booking and slot
commands accept exactly one of `handle` (personal link) or `teamSlug` (team link). Team
slugs keep their stored case; collective types require every configured host. Activated
round-robin types offer the union and assign one available host; `book` returns its safe
`assignedHost` name/time zone. Replaying the same JSON/key retains the selection. See
[round-robin scheduling](/docs/round-robin-scheduling) for explicit activation and fairness. `reschedule` and `cancel` by ID require hosting that booking in the key's
organization. A management token instead acts as the invitee. These operations can send
the same notification emails and calendar updates as the booking page.

Choose a meeting length from the event type's `allowedDurationsMinutes`, returned by
`event` or `slots`. Pass it as JSON `durationMinutes` or use `--duration-minutes 60` on
`slots`, `book` and `reschedule`. The option accepts whole minutes from 1 to 1440; the
server also checks the event type's allowed list. If both JSON and the option supply a
length, they must agree. Keep the same selection when paging through slots and booking.
Omitting it uses the default for slots and new bookings. Rescheduling without a selection
keeps the booking's actual length, even if the host has since removed that option;
an explicit new length must be in the current list.

For example, `hourmere slots --input slots.json --duration-minutes 60` finds hour-long
slots, and `hourmere book --input booking-request.json --duration-minutes 60 --output booking-result.json`
books the chosen slot with that length.

For example, put this JSON into a local request file, then run
`npm run --silent cli -- slots --input slots.json`:

```json
{
  "handle": "ada",
  "slug": "intro",
  "timeZone": "Europe/Berlin",
  "startDate": "2026-11-02",
  "endDate": "2026-11-02",
  "maxSlots": 20
}
```

For a team link such as `/team/Cobaltmere/interview`, replace `"handle": "ada"`
with `"teamSlug": "Cobaltmere"` and use `"slug": "interview"` in both the slots
and booking JSON. Do not provide both namespace fields. The CLI forwards the same JSON
without a separate team command.

Read notifications with `event --input event.json`, where the file contains
`{"id":"<event-type-id>"}`. Replace them with
`npm run --silent cli -- set-event-notifications --input notifications.json`:

```json
{
  "id": "<event-type-id>",
  "notifications": {
    "reminders": [],
    "followUps": [
      {
        "id": "one-hour-later",
        "offsetMinutes": 60,
        "recipients": { "invitee": true, "guests": false, "host": false },
        "hostNote": "Thank you for your time."
      }
    ]
  }
}
```

The command returns the full event type and changes only future new bookings, without
immediate email. Both arrays are required; two empty arrays disable scheduled messages.
See [Reminders and follow-ups](/docs/reminders-and-follow-ups) for timing, recipients,
host notes and known limitations.
Use a `full` key with personal-owner or team-owner/admin permissions. The server applies
the same [validation rules](/docs/api-conventions#event-type-notification-settings)
as REST and MCP; failure retains the error code and exits 1. Follow-up notes also require
the operator's [host-note setting](/docs/notifications#host-notes-and-hosted-email-abuse-controls).

Keep all filters unchanged when continuing a page. Catalogs and slots return `nextAfter`;
pass it as `after` until null. Booking lists return `nextCursor`; pass it as `cursor` until
null. The CLI makes one bounded request per invocation, rather than silently fetching an
unlimited list. Availability can change between pages and before booking.

For a cancelled search, save `{ "status": "cancelled", "q": "ada@example", "order": "desc" }`
in a file and run `hourmere list --input query.json`. Search matches literal substrings
of the booker's name/email or current event-type title, ignoring case according to the
database locale, without accent folding. It excludes guests, notes and answers. The trimmed
query is limited to 100 UTF-16 code units; controls are rejected. With no status filter,
both confirmed and cancelled records are included. Results remain limited to bookings
you host in the key's organization; team-admin status does not broaden that scope.
See [search rules and limitations](/docs/rest#search-the-booking-list).

`hourmere list --json` includes `series` on every booking. It is `null` for ordinary
and imported bookings. A series member has `{ id, ordinal, count }`, where `ordinal`
is one-based and `count` is the original series size. Rescheduling preserves both.

Host booking fields from `list` include optional `rescheduledToId`: the immediate successor
in the same organization that the caller also hosts, or null when none is available. It is
returned even when the successor falls outside the current page or filters. Public/manage
responses omit it. The predecessor's `status` remains `cancelled`; `rescheduledToId`
distinguishes a reschedule, while `rescheduledFromId` points back to the predecessor.

Pass `{ "bookingId": "<booking UUID>" }` to `hourmere booking --input FILE` to read one
booking you host in the key's organization. A saved `routing` snapshot is included when
present, even while routing forms are disabled. Keep the output private because it can
contain invitee answers. See [MCP booking detail](/docs/mcp#read-one-booking).

中文：`booking` 通过 `bookingId` 读取当前组织内由你主持的预约。已保存的 `routing` 快照在路由
表单停用后仍可读取，输出可能包含受邀人的回答。

## Manage booking webhooks

```sh
hourmere webhooks list --json
hourmere webhooks create --input webhook.json --output webhook-result.json
printf '%s\n' '{"id":"WEBHOOK_UUID","isActive":false}' | hourmere webhooks update --input - --json
printf '%s\n' '{"id":"WEBHOOK_UUID"}' | hourmere webhooks delete --input - --yes --json
printf '%s\n' '{"id":"WEBHOOK_UUID","gracePeriodHours":12}' | hourmere webhooks rotate-secret --input - --output rotated-secret.json
printf '%s\n' '{"id":"WEBHOOK_UUID"}' | hourmere webhooks end-secret-grace --input - --json
printf '%s\n' '{"id":"WEBHOOK_UUID"}' | hourmere webhooks deliveries --input - --json
hourmere --help
```

The list command accepts a `read` or `full` API key and returns `{ data: [...] }` with
endpoint metadata only. Creation, update, deletion, rotation and grace termination require a `full` key. Use a key
from the organization you want to manage, held by its verified personal owner or a
current team owner/admin. Denials retain REST codes such as `insufficient_scope` and
`insufficient_role`.

Save the destination and subscriptions in a JSON file such as `webhook.json`, or
pass the JSON on standard input with `--input -`. Use standard input when the
destination URL contains a credential.

The `events` values for `webhooks create` and `webhooks update` are `booking.created`,
`booking.rescheduled`, `booking.cancelled`, `booking.reschedule_requested`,
`booking.reschedule_request_expired`, `booking.attendee_no_show_changed` and
`workflow.executed`. Adding `workflow.executed` requires enabled workflows.
While workflows are off, adding it exits with status `1` and `workflows_disabled`
on stderr (REST 404). On create, this takes precedence over `webhooks_disabled` (REST 409).

```json
{
  "url": "https://receiver.example.com/hourmere",
  "events": ["booking.created", "booking.cancelled"]
}
```

The server defaults `isActive` to `true`. Creation returns `{ webhook, secret }` once.
Rotation takes `{ id, gracePeriodHours? }` and returns `{ secret, graceEndsAt }`. The new
secret is shown once. `gracePeriodHours` accepts whole hours from 0 to 168. Omitting it or
passing `0` switches immediately to the new secret and keeps deliveries single-signed.
A positive duration enables both signatures until `graceEndsAt`. On either command, `--output FILE`
saves the response to a new file with permissions `0600`, refuses existing paths and
symlinks, and prints only
`{"outputWritten":true}`. Use this mode in environments that capture terminal output.
For a private pipe, explicit `--json` sends the complete response to stdout.
Both commands require one of these options. Keep the response out of shell history and
logs, and install the secret in the receiver's secret store. For a lost response,
use the list to check whether the endpoint was created, then rotate its secret if needed.
See [Booking webhooks](/docs/webhooks) for receiver rotation, event kinds, destination
policy and configuration.

`webhooks end-secret-grace` takes `{ id }` and immediately removes the previous signing
secret. It returns `{ "ended": true }` even if grace has already ended.

Update returns the changed endpoint metadata. Pass the fields you want to change, using
`id` from the list. The endpoint URL is immutable. To pause after a destination's
allowlist entry is removed, pass just `id` and `isActive: false`. Delete requires
`--yes`, waits for any in-flight delivery attempt, and returns `{ "deleted": true }`
after removing the endpoint and its retained deliveries. Missing and out-of-organization
IDs return `webhook_not_found` for both commands.

Delivery history accepts `read` or `full` and returns `{ data, nextAfter }` with up to
fifty metadata rows from the last thirty days, newest first. Pass `nextAfter` as `after`
in the next JSON input until it is null. Payloads, headers and secrets are omitted.
History, rotation and grace termination also return `webhook_not_found` for missing and foreign endpoints.
Treat `Webhook.events` and `WebhookDelivery.eventType` as open enums and ignore unknown
event types. Every delivery record has a required UUID `bookingId`.

中文：`webhooks list` 使用 `read` 或 `full` 密钥。`webhooks create` 使用 `full`
密钥，并要求 `--output` 或显式 `--json`。带日志采集的环境请使用 `--output`，它会把
一次性签名密钥写入新建的私有文件，标准输出仅确认文件已写入。
`webhooks update` 和 `webhooks delete` 均使用 `full` 密钥。更新可修改订阅事件和启用状态，
目标 URL 固定。删除必须加 `--yes`，成功时会清除保留的投递记录。
`webhooks rotate-secret` 使用 `full` 密钥，需指定 `--output` 或 `--json`，
仅在本次响应中返回新密钥和宽限结束时间。`gracePeriodHours` 可设为 0 至 168 的整数。
省略或传入 `0` 会立即切换到新密钥，投递继续使用单个签名。
`webhooks end-secret-grace` 使用 `full` 密钥，可提前结束宽限并删除旧密钥。
`webhooks deliveries` 使用 `read` 或 `full` 密钥，每页最多返回 50 条投递元数据。
将 `nextAfter` 作为 `after` 请求下一页，直至其为 null。
目标 URL 含凭证时，用 `--input -` 从标准输入传入 JSON。
工作流关闭时，新增 `workflow.executed` 订阅会使 CLI 以状态码 `1` 退出，
并在标准错误输出 `workflows_disabled`（对应 REST 404），创建时优先于 `webhooks_disabled`。

## Draft open-time email snippets

Save a request such as the following to `snippet-request.json`, using future instants:

```json
{
  "slug": "intro",
  "from": "2026-11-09T00:00:00-08:00",
  "to": "2026-11-16T00:00:00-08:00",
  "count": 3,
  "displayTimeZone": "America/Los_Angeles",
  "locale": "en"
}
```

```sh
hourmere open-time-snippet --json --input snippet-request.json
# From a source checkout:
npm run --silent cli -- open-time-snippet --json --input snippet-request.json
```

Use exactly one of `eventTypeId` or `slug`; `from`/`to` are offset-bearing instants spanning
at most 31 elapsed days. `count` defaults to 3 and accepts 1–10. Optional `durationMinutes`
is supplied in JSON; omitted language and display zone use the caller's profile defaults.
`--json` makes the normal JSON output explicit. The response includes `slots` with direct
links, `text` and `html` for your draft. Generation sends no mail and reserves no time.
`read`, `bookings` and `full` keys work with personal-owner or team-owner/admin permission,
when the operator enables `SLOT_SNIPPETS_ENABLED`. When off (the default), the CLI exits 1
with empty stdout, without `outcomeMayBeUnknown`, and writes this JSON to stderr:

```json
{
  "error": "slot_snippets_disabled"
}
```

A server that predates open-time snippets returns the same unknown-tool response and is
also reported as not enabled. Ask the operator to upgrade that server before enabling
`SLOT_SNIPPETS_ENABLED`. See [the agent guide](/docs/open-time-snippets) for
response fields, DST boundaries, no-times errors and the booking page's taken-time fallback.

## Explain why times cannot be booked

```sh
echo '{"eventTypeId":"…","date":"2026-11-16","timeZone":"Europe/Berlin"}' |
  hourmere troubleshoot-availability --input -
```

The output lists every possible start time of that local day with `status` and reason codes
(for example `outside_working_hours`, `calendar_busy`, `daily_limit`), identical to REST and MCP.
It needs a `full` key and personal-owner or team-owner/admin permission; otherwise it fails with
`event_type_not_found`. See [Troubleshoot availability](/docs/availability-troubleshooting) for the reason codes.

## Create and manage event types

Creation requires `slug`, `title` and `durationMinutes`. The web form's suggested booking
link, duration preset buttons and connected-service location default are conveniences;
REST, MCP and CLI do not apply those suggestions. Omitted location configuration stays
unset. Timing units remain whole minutes for notice/buffers and whole calendar days for
`bookingWindowDays`, regardless of the web editor's selected display unit.

Enable or disable with `isActive: true` or `false` through REST
`PATCH /api/v1/event-types/{id}`, MCP `update_event_type`, or CLI `update-event`.
MCP and CLI take `id` beside the changed fields; omitted fields keep their saved values.
These writes require a `full` API key and the existing ownership/organization permissions.
Disabling does not cancel existing bookings. Delete uses the web confirmation or REST
`DELETE /api/v1/event-types/{id}` (204 on success); REST has no confirmation step.
There is currently no event-type deletion MCP tool or CLI command. See
[creating and managing event types](/docs/event-types) for the editor, copying rules and limitations.

中文：三个接口均需明确传入创建字段，不套用网页的链接建议或已连接会议服务默认值。
用 `isActive` 启停不会取消已有预约；删除仅支持网页确认或 REST，目前没有 MCP／CLI 删除命令。

## Preview a booking series

For the complete booking and management flow, see [recurring bookings for agents](/docs/recurring-bookings#for-agents).

`hourmere series preview --input FILE|-` accepts a `read`, `bookings` or `full` key.
Use `handle` and `slug` from a personal booking link, or the exact-case `teamSlug` and
`slug` from a team link. When available, `slots` reports the event's `eventType.recurrence`
with its governing time zone, allowed patterns and occurrence limit.

```sh
printf '%s\n' '{"handle":"ada","slug":"coaching","firstLocalStart":"2027-02-02T09:00:00-05:00","rule":{"pattern":"weekly","count":6},"durationMinutes":30}' | hourmere series preview --input -
```

Give `firstLocalStart` with the numeric UTC offset for the event's recurrence zone on
the first date. The rule takes `weekly`, `fortnightly` or `monthly_weekday` and a `count`
that includes the first date. For `monthly_weekday`, also pass `ordinal` (`1`–`4` or
`"last"`) and ISO `weekday` (`1`–`7`). Omit `durationMinutes` to use the event's default.

The preview returns availability for every requested date, `canBook` for the series,
and the event's governing zone. Previewing reserves no time. If stale calendar data
prevents a result, the CLI returns `calendar_sync_unavailable` on stderr and exits 1.
While recurring bookings are off, it exits 1 with `recurrence_not_supported`.

中文：`series preview --input FILE|-` 可用 `read`、`bookings` 或 `full` 密钥，返回周期内所有日期的可用性，
不会占位。个人链接用 `handle`，团队链接用区分大小写的 `teamSlug`，两者均需传入 `slug`、
带数字 UTC 偏移的 `firstLocalStart` 和包含 `pattern` 与 `count` 的 `rule`。实例关闭周期预约时返回
`recurrence_not_supported`，日历数据过期且无法判断可用性时返回 `calendar_sync_unavailable`。

## Book a series

`hourmere series book --input FILE|-` accepts a `bookings` or `full` key.
Use the personal `handle` or exact-case `teamSlug`, `slug`, `firstLocalStart`, `rule`,
and the same duration choice as `series preview`. Set `expectedPreview` to the
complete preview response, include the usual `invitee` details, and generate a
random `idempotencyKey` of 1–255 printable ASCII characters. Retain the input in
case the response is lost.

```sh
hourmere series book --input series-request.json --output series-result.json
```

The first success contains the private series `manageToken`. Stdout redacts it.
Use `--output` to save the response to a new private file (mode `0600`).
A repeat with the same key and inputs returns the original series and its current
occurrence bookings with `manageToken: null`. Failed requests return a safe JSON error
code on stderr and exit 1. New creates return `recurrence_not_supported` while
recurring booking admission is off on the instance.

中文：`series book` 需要 `bookings` 或 `full` 密钥。提交完整的 `expectedPreview`、
预约人信息和随机 `idempotencyKey`。标准输出隐藏系列令牌，可用 `--output`
将首次成功响应保存到权限为 `0600` 的新文件。重放不会返回令牌。实例关闭周期预约时，
新请求返回 `recurrence_not_supported`，退出状态码为 1。

## Read booking series

`hourmere series list` lists series you host in the acting organization. Pass
`--input FILE|-` with `limit` (1–100, default 50) and the previous page’s `nextAfter`
as `after`. A null cursor marks the last page.

`hourmere series get --input FILE|-` accepts either `seriesId` for host access or
`seriesManageToken` for booker or guest access. Pass the token in private JSON over
stdin. Each occurrence lists its current booking and link state. Hosts and bookers can
read the join URL in `location` for a confirmed, ready occurrence even after it starts.
Guests get only the location kind for automatic Teams and `askInvitee` phone locations,
and see `none` for failed links. Keep detail output private.

Both commands accept `read`, `bookings` or `full` keys and continue to serve existing
series while new admission is off. Missing or inaccessible
series return `series_not_found`.

`series list` 分页列出当前组织中你主持的系列。`series get` 接受 `seriesId` 或
`seriesManageToken`。请通过标准输入传入私密令牌。访客对自动 Teams 会议和向预约人收集号码的
电话场次只可读取地点类型，链接失败时状态显示为 `none`。关闭新系列准入时，已有系列仍可读取。

## Reschedule one occurrence

A primary booker can use `hourmere reschedule --input -` with a `bookings` or `full` key to move
one occurrence of an existing series, including while new series admission is off.
Pass the private `seriesManageToken`, the occurrence's `ordinal`, the latest
`revision` from `series get` as `expectedRevision`, and the new `start`.
You may include `durationMinutes`. The usual invitee move limit and deadline apply.
The result contains the replacement booking and `manageToken: null`. The same
series token continues to select this ordinal. Guest tokens and unknown members
return `booking_not_found`. For `series_changed`, read the latest series before moving.

To answer a pending host request, include its `rescheduleRequestId`. An identical
pick replays the saved booking even when the original `expectedRevision` is now stale.
An expired or replaced request, or a different answer, returns `reschedule_request_changed`.

预约人通过 `hourmere reschedule --input -` 传入私密的 `seriesManageToken`、场次序号 `ordinal`、
最新版本号 `expectedRevision` 和新开始时间 `start`。访客令牌返回 `booking_not_found`。
改期成功后仍使用同一令牌和序号。回应主持人的改期请求时传入 `rescheduleRequestId`，
同一请求的相同选择可用原版本号安全重放。

## Cancel one occurrence

The primary booker can use `hourmere cancel --input -` with a `bookings` or `full` key
to cancel one occurrence while new series admission is off. Supply the private
`seriesManageToken`, the occurrence's `ordinal` and the latest `revision` from
`series get` as `expectedRevision`. You can include a `reason`.
The result is the cancelled booking. Other occurrences keep their current status.
Guest tokens and unknown members return `booking_not_found`. The usual invitee
cancel deadline and meeting start checks apply.

For a pending host request, include its `pendingReschedule.id` as `rescheduleRequestId`.
Replaying that cancellation returns the saved booking even with the original revision.
A picked, replaced or expired request returns `reschedule_request_changed`. For
`series_changed`, read the latest series before deciding whether to cancel.

预约人通过 `hourmere cancel --input -` 传入私密的 `seriesManageToken`、场次序号
`ordinal` 和最新版本号 `expectedRevision`，只取消该场次。访客令牌返回
`booking_not_found`。回应主持人的改期请求时传入其 `rescheduleRequestId`，
即使原版本号已过期，重放同一取消请求仍会返回已取消的预约。

## Cancel a booking series

`hourmere series cancel --input FILE|-` accepts a `bookings` or `full` API key.
Supply exactly one of `seriesId` for a series you host or the primary booker's
`seriesManageToken`. Pass the token in private JSON, preferably over stdin.
Guest capabilities return `series_not_found`.

Set `scope` to `all` to cancel every upcoming confirmed occurrence, or set it to
`following` and give `fromOrdinal` to start at that occurrence's stable ordinal.
Include `expectedRevision` from the latest `series get` and a fresh random
`idempotencyKey` of 1–255 printable ASCII characters without spaces. `reason` is optional.

The result lists `affected` and `unchanged` occurrences and the current `revision`.
A booker's request is refused in full with `booking_cancel_deadline_passed` if
any selected occurrence has reached its cancellation deadline. For `series_changed`,
read the latest series and review the occurrences before submitting a new request.
After a lost response, resend the same input and request key. A replay returns
`replayed: true` and queues no additional mail. Existing series can still be cancelled
while recurring booking admission is off.

中文：`series cancel` 接受 `bookings` 或 `full` 密钥。主持人使用 `seriesId`，预约人通过
私密 JSON（建议使用标准输入）传入 `seriesManageToken`。访客令牌返回 `series_not_found`。
传入 `scope: "all"` 取消全部尚未开始且已确认的场次，或传入 `scope: "following"` 与
`fromOrdinal`，从指定的固定场次序号起取消。还需传入 `series get` 返回的最新版本号
`expectedRevision` 和随机的 `idempotencyKey`。若任一选中场次已过预约人的取消截止时间，
整次请求会被拒绝。用相同输入和密钥重放不会重复发送邮件。关闭新系列准入时仍可取消已有系列。

## Configure meeting lengths

`create-event` and `update-event` require a `full` API key and keep the same organization,
role and ownership checks as REST. Their JSON fields are `durationMinutes` for the default
and `allowedDurationsMinutes` for the complete list, kept in ascending order. Supplied lengths are sorted before storage.
Offer 1–12 distinct lengths,
each 1–1440 whole minutes, and include the default. The `--duration-minutes` option is for
slot, booking and reschedule selection; use JSON for event-type configuration.

For example, save `{ "slug": "intro", "title": "Introduction", "durationMinutes": 30,
"allowedDurationsMinutes": [15, 30, 60] }` to a request file, then run
`hourmere create-event --input event-request.json`. Updates use a flat object such as
`{ "id": "<event-type-uuid>", "durationMinutes": 60, "allowedDurationsMinutes": [30, 60] }`
and `hourmere update-event --input event-update.json`. Omitting the list on creation
makes a single-length type. See [multiple meeting lengths](/docs/multiple-durations) for
update compatibility, rescheduling and shared-rule limits.

## Configure notice, booking window and buffers

The same event-type create/update JSON accepts `minimumNoticeMinutes` (0–525600 whole
minutes), `bufferBeforeMinutes` and `bufferAfterMinutes` (0–1440 whole minutes each).
`bookingWindowDays` uses **whole calendar days**, 1–3650, or `null` for no limit.
For example, `{"minimumNoticeMinutes": 120, "bufferBeforeMinutes": 15,
"bufferAfterMinutes": 30, "bookingWindowDays": 14}` means two hours' notice, a
15-minute buffer before, a 30-minute buffer after, and a 14-day booking window.
Omitted update fields keep their current values. The web editor's minute/hour/day
selector is a display convenience; API input and output units do not change.
Notice and buffers use elapsed minutes; a 1440-minute notice is exactly 24 hours.
Booking windows retain calendar-day semantics in the host's schedule time zone across
daylight saving time. See [event-type timing settings](/docs#notice-booking-window-and-buffers)
for ranges, conversions and limitations.

Use the existing `create-event` or `update-event --input FILE` JSON input; updates
include `id` beside the changed fields. There are no hour/day configuration flags.

## Configure an after-booking redirect

Use `event` to read `successRedirect` and `create-event` / `update-event` with a `full` key
to write it through JSON or the matching redirect flags.
`--success-redirect-url`, `--success-redirect-parameters`,
`--success-redirect-include-invitee-personal-data` and `--success-redirect-allow-embed-parent`
construct the replacement object; `--clear-success-redirect` clears it. See
[after-booking redirects](/docs/after-booking#cli) for flag syntax, privacy warnings,
field errors and the current limitations.

## Use routing forms

Routing forms are on by default. A self-hosted operator can turn them off with
`ROUTING_FORMS_ENABLED=false` and a server restart. The `routing-forms` commands
stay in CLI help while off, but calls report `routing_forms_disabled` on stderr
and exit with status 1.
Submit answers with `routing-forms route` and save a continuation to a private file with
`--output`. Use `routing-forms resolve` and `routing-forms slots` to choose a time,
then pass `routeToken` as the only event selector to `book --input FILE`.
See [routing form commands and examples](/docs/routing-forms-api).

## Booking and private results

Choose a slot's UTC `start` unchanged. A booking input could contain:

```json
{
  "handle": "ada",
  "slug": "intro",
  "start": "2026-11-02T08:00:00Z",
  "invitee": {
    "name": "Test Invitee",
    "email": "invitee@example.test",
    "timeZone": "Europe/Berlin"
  },
  "idempotencyKey": "replace-with-a-new-random-UUID-for-this-booking"
}
```

Optional `invitee.locale` is the same BCP 47 notification preference as REST and MCP.
The [shared locale registry](/docs/interface-languages) matches supported languages;
unsupported languages and missing messages fall back to English. Dates use the recipient
language and time zone; retries, reschedules and cancellation retain the saved locale.

Generate and retain a random idempotency key before each booking, along with that booking's
input. The CLI requires it and never generates a disposable key that would be lost after a
network failure. After checking the request and recipient, create the booking and retain
its one-time management token in a new private file:

```sh
npm run --silent cli -- book --input booking-request.json --output booking-result.json
```

`--output` reserves a **new** file before contacting the server, with permissions `0600`,
and writes the full JSON result including its `manageToken`. It refuses an existing file,
directory or symlink, preventing accidental overwrites and token loss through a bad output
path. The file is flushed before the CLI reports `{"outputWritten":true}`. Keep request and
result files out of Git, backups shared with others and logs. Stdout otherwise carries the
JSON result with management tokens and API keys redacted, including copies in nested text;
the CLI never prints booking management capabilities. Other returned information, such as attendee
email addresses, remains private booking data: redirect it only to destinations you trust.

`one-time-links create` prints its new private booking URL once to stdout so you can
copy it. It refuses `--output` before contacting the server and never writes the URL
to config, history or other files. Keep terminal capture and shell redirection private.
The retained `idempotencyKey` prevents a retry from creating
another link, but no response cache can recover a lost URL. See
[one-time booking links](/docs/one-time-links) for UI, REST, MCP and CLI examples.

Use `reschedule --input move-request.json --output moved-result.json` to retain the new
booking's result. Host moves return `manageToken: null` and preserve the invitee's existing
links; invitee moves return a new token. Input is `{"bookingId":"...","start":"..."}` for a host move, or
the same object with `manageToken` instead of `bookingId` for an invitee move. Cancellation
uses `{"bookingId":"...","reason":"..."}` or a private `manageToken` input. There is no
interactive confirmation: running a mutation command is the instruction to perform it.

## Failures and recovery

Success exits **0**. Usage, local input/output, protocol and domain errors exit **1**.
Network failures or generic HTTP transport errors exit **3**. Errors are JSON on stderr
with a stable `error` code, an HTTP `status` when available, and `retryAfterSeconds` when
provided. Untrusted server messages, URLs and exception causes are not printed.

A failure after the call begins includes `outcomeMayBeUnknown: true`, except
`slot_snippets_disabled` from `open-time-snippet`, which is a definite failure. A reserved result
file can remain empty or incomplete after a failed call or write: do not treat it as a
successful booking, and retain the original request. Inspect the server before retrying.

- For a lost **book** response, repeat the exact request with the same key and
  `idempotencyKey`. A committed booking replays with `manageToken: null`; it cannot return
  the original secret again. Hosts can use `list` and booking IDs; invitees need their
  notification email's management link if the original response was lost. Use a new output
  filename for each attempt. A different request with the same key gets
  `idempotency_key_reused`.
- **Rescheduling is not idempotent.** Never retry automatically. Inspect `list` and
  `rescheduledToId` and `rescheduledFromId` first. The previous booking ID points to a cancelled booking. A
  booking-specific token stays there after an invitee move, but follows host moves;
  an email token always follows the chain and retrying it can move the meeting again.
- Cancellation cannot be undone. Repeating it returns `booking_cancelled`.

All local integration tests use synthetic identities, real HTTP and helper-owned temporary
PostgreSQL databases. They do not send mail, access a real calendar or configure hosted
ChatGPT/claude.ai connectors.

For an activated round-robin link `/team/Cobaltmere/intro`, use the same JSON shape:

```json
{
  "teamSlug": "Cobaltmere",
  "slug": "intro",
  "timeZone": "UTC",
  "startDate": "2026-11-02",
  "endDate": "2026-11-02"
}
```

Pass the returned start to `book` with a fresh random `idempotencyKey`; retry that same
input if the response is lost. Clients do not choose a pool host.

## Automatic Meet and original calendar copies

`list` returns only this key user's optional `calendarCopy` status. `retry-meeting` forwards
`retry_conference`; `retry-calendar-copy` forwards `retry_calendar_copy`. Both use
`{"bookingId":"<current-booking-uuid>"}` in `--input`, require current verified original-host
permissions, and never accept a replacement calendar, organizer or management token. Unknown
accepted imports are reconciled without a second blind POST. Unconfigured original copies
cannot be added by retry. Collective organizer selection is authenticated event-type configuration;
round-robin allocation uses the actual eligible winner and public `book` cannot select one.


Automatic single-host Zoom uses the existing `retry-meeting` command and MCP
`retry_conference` authority. Supply `{"bookingId":"<id>"}` through `--input`; an API key
may retry an already authorized booking for its current verified pinned organizer. Browser
consent is required to authorize Zoom permissions. Account selection uses REST with the
actual host's own `full` API key; the CLI has no account-selection tool. A claimed create
with no validated ID remains ambiguous: retry does not issue another POST or adopt a guessed
meeting. Inspect/remove any orphan in Zoom before replacing the booking. Personal and
individual single-host team events are supported; collective/round-robin automatic Zoom
requires a later per-host policy. See [Automatic Zoom for one host](/docs/automatic-zoom).

## Meeting location choices

Configure an ordered `locations` list through the event-type create/update operations,
and choose `locationOptionId` for slot availability and booking. An invitee-phone option additionally requires
`inviteePhone`, normalized to E.164 after removing common phone separators.
CLI `slots` and `book` accept `locationOptionId` in their JSON input files.
Rescheduling keeps the original choice. See [meeting location choices](https://hourmere.com/docs/location-choices)
for configuration examples, public discovery, compatibility and conference rules.

## Ask an invitee to choose another time

Hosts can send `POST /api/v1/bookings/{id}/request-reschedule` with
`{"idempotencyKey":"<random UUID>","note":"Could you choose another time?"}`.
The MCP equivalent is `request_reschedule` with `bookingId` and the same fields;
CLI users run `hourmere request-reschedule --input request.json`.
A `bookings` or `full` API key and existing host permission are required.
The optional plain-text note is limited to 2000 UTF-16 code units. Self-hosted
instances include it in the email body. Cloud omits it from email but retains it
in the authorized response. Retain the UUID and identical input for safe retries.
Use a new UUID to replace the outstanding request.

The returned booking stays `confirmed`, with optional `pendingReschedule` containing
`id`, `expiresAt` and `note`. The original time stays booked and blocks availability
until the invitee uses their normal manage link to pick another time or cancel.
The request expires after 48 hours, when the original meeting starts, or at the booking's
[effective reschedule deadline](/docs/change-deadlines) (the earlier of its
reschedule and cancel instants), whichever comes first; after that deadline a
new request fails with `booking_reschedule_deadline_passed`. Expiry keeps that time and notifies the host. Imported and group-seat bookings
cannot receive a request. Picking uses the normal availability rules and reschedule
limit, calendar updates, conference handling and reminders.

When answering a request through REST or MCP, include `rescheduleRequestId` from
`pendingReschedule.id` with the managed pick or cancel input. This rejects stale
replaced requests and makes identical retries safe; a replayed pick returns the
same successor with `manageToken: null`. Without that field, existing ordinary
reschedule retry semantics remain unchanged. Except for that saved pick replay, an
answer to a request that expired, was replaced or was resolved by a move fails with
`reschedule_request_changed`, as does a pick after cancellation. Replaying a cancellation keeps its original reason even
if a different reason is supplied. With the request email's token, REST
`GET /api/v1/bookings/manage` reports what happened in `rescheduleRequest`; MCP and CLI
have no invitee read of a manage token.

## Configure booking limits

Use `hourmere create-event --input event-request.json` or
`hourmere update-event --input event-update.json` with a `full` API key. Put
`maxBookingsPerDay`, `maxBookingsPerWeek` and `maxBookingsPerMonth` in the JSON file;
updates include `id` alongside changed fields. `--input -` reads the same JSON from
stdin. Read the saved settings with `hourmere event --input event-query.json`, where
the query contains `id`.

Each ceiling is a whole number from 1 to 1000, or `null` for no ceiling. Omitted
update fields preserve the saved setting. Configured allowances must satisfy
day ≤ week ≤ month, comparing each pair that is set, including day/month without a
weekly limit. See [booking limits](/docs/booking-limits) for examples, host schedule
time zones, Monday-based weeks, calendar months and counting rules. Lowering a
ceiling does not cancel existing bookings.

## Configure reschedule and cancel deadlines

Put `rescheduleCutoffMinutes` and `cancelCutoffMinutes` in the same `create-event` or
`update-event` JSON file, for example
`{ "id": "EVENT_TYPE_ID", "rescheduleCutoffMinutes": 2880, "cancelCutoffMinutes": 1440 }`.
Each is a whole number from 1 to 525600, or `null` for no deadline. From that many
minutes before the start, the invitee can no longer reschedule or cancel through their
link; `reschedule` and `cancel` with `bookingId` are not limited. See
[reschedule and cancel deadlines](/docs/change-deadlines) for the full rules.

Invitee rescheduling closes at the earlier of the reschedule and cancel deadline
instants, using the booking's snapshot; null contributes no limit from that side.
A refusal caused only by the cancel deadline still returns
`booking_reschedule_deadline_passed`. Reschedule requests expire at this effective
deadline, and new requests are refused once it is reached.
These are elapsed minutes, independent of the invitee's display time zone and daylight
saving changes: `1440` means exactly 24 hours. With `cancelCutoffMinutes: 1440` and
`rescheduleCutoffMinutes: 120`, both invitee actions close 24 hours before the start.
The exact deadline instant is closed; 1 millisecond before it remains eligible, subject
to the other booking rules. Host actions still require the caller to host the booking;
team-admin status alone grants no extra MCP/CLI or API-key access.

## Manage meeting polls

Use `hourmere polls <command> --input -` with an API key for the poll's organization.
`hourmere --help` separates host management from public voting commands.
Personal event owners and current team owners or admins can manage polls. Reads allow
`full`, `read` or `bookings`. Writes require `full` or `bookings`. All poll commands
read JSON only from stdin and reject `--output`. Keep idempotency keys and invitation
addresses out of shell history and process arguments.
Voter commands also need the voter’s own poll credential where applicable. A host key
does not act as a voter or supply their consent.

`create` takes `eventTypeId`, offset-bearing `candidateStarts` and `deadlineAt`, an IANA
`displayTimeZone`, and `admissionMode` of `public_link` or `invited`. The `visibility`
default is `private`; use `aggregate` to show totals to voters. `durationMinutes`
defaults to the event's duration. A `slot_unavailable` error lists `unavailableStarts`
to replace. Create and rotate-link return the new `publicLink` only on the successful
write, so keep stdout private. Invited polls have `publicLink: null` and reject rotation
with `poll_link_unavailable`. An exact create retry returns `poll_already_created` with
`pollId` (null if deleted). To replace a lost link, read the current `hostRevision` and
rotate with a fresh key. Rotation invalidates the previous link immediately. An exact
rotation retry returns `poll_link_already_rotated`.

All roster and rotation commands take the poll's `id`. `invite` takes up to 40
`invitees` with `name`, `email`, optional `locale` and optional
`timeZone`. It queues email only to supplied addresses, within mail and admission limits.
An exact retry reports current roster outcomes without sending again. Use the current
`expectedHostRevision` for `resend-invitation`, `remove-voter`, `remove-unverified` and
`rotate-link`. `resend-invitation` and `remove-voter` also take `voterId`.
`remove-unverified` removes only unverified public enrollments and keeps
host invitations. Keep the original payload and random `idempotencyKey` for retries of
create, invite, resend or rotation.

`list` accepts an empty input object, an optional `limit` from 1 to 100 and an optional
`after` cursor from `nextAfter`.
`get` and `results` take `id`. `close`, `cancel` and `delete` take `id` and
`expectedHostRevision`. `results` returns the current results and ballot revisions.
Availability is advisory, and finalization checks it again. Include the booker in
`attendeeVoterIds` and provide the ballot revision for every selected voter. Set
`acknowledgeConditional` to `true` when selecting a voter who answered `if_need_be`.
If the finalization response is lost, replay the exact input with the original key.
The response contains safe booking metadata and `replayed`. A different key for an already
scheduled poll returns `poll_already_scheduled` with the poll ID, booking ID, chosen slot ID,
status and host revision. `delete` confirms removal and preserves any linked booking.

For public voter commands and working examples, see the
[meeting-poll integration guide](https://github.com/hourmere/hourmere/blob/main/docs/meeting-polls-api.md).
See the [host guide](/docs/meeting-polls) and [voter guide](/docs/meeting-poll-voting) for the web app.

中文：管理命令使用投票所属组织的密钥，并要求调用者是个人活动的所有者或团队当前的所有者或管理员。`hourmere --help` 分别列出主持人管理命令和公开投票命令。读取接受 `full`、`read` 或 `bookings` 密钥，写入需要 `full` 或 `bookings`。所有投票命令通过 `--input -` 从标准输入读取 JSON，不支持 `--output`。相关投票操作还需要投票人自己的凭证和本人同意。

创建公开投票或更换链接时，只有首次写入成功才返回 `publicLink`。更换后旧链接立即失效。仅限受邀者的投票没有公开链接。重试创建可查询 `pollId`，重试邀请会返回当前名单状态，不会重发邮件。每批最多邀请 40 人，邮件只发给本次提交的地址。批量移除未验证的公开报名会保留主持人发出的邀请。

确认预约时，系统会再次检查可用性，并核对结果版本和每位入选者的选票版本。选择回答“必要时可以”的投票人时，须明确确认。若响应丢失，请用原幂等键和完全相同的输入重试。若改用新键，`poll_already_scheduled` 会返回预约 ID、候选时段 ID 等可公开给管理者的信息。删除投票会保留关联预约。公开投票命令及用法示例见[会议投票集成指南](https://github.com/hourmere/hourmere/blob/main/docs/meeting-polls-api.md)。网页操作请参阅[主持人指南](/docs/meeting-polls)和[投票人指南](/docs/meeting-poll-voting)。

## Record attendee no-shows

[Marking no-shows](/docs/no-shows) records private per-attendee attendance after the
scheduled start. Use REST `PATCH /api/v1/bookings/{id}/attendees/{attendeeId}/no-show`,
MCP `set_attendee_no_show`, or CLI `set-no-show` with `bookingId`, `attendeeId` and
`noShow`. API keys require `bookings` or `full` plus booked-host authority. API keys
of every scope and MCP OAuth can read or mark attendees only on bookings the caller
hosts in the current organization. Non-host team owners/admins need a browser session;
agent credentials receive `booking_not_found`, just as for a missing booking.
Invitee pages and messages are unchanged, including scheduled follow-ups.
Counts of marked attendees appear in [booking activity](/docs/analytics) (`noShows`), also
through MCP `get_booking_activity` and CLI `booking-activity`.

## Booking waitlists

See [booking waitlists](/docs/booking-waitlist) for host settings, entry management,
invitee consent and verification, REST/MCP/CLI inputs, scopes, privacy and retention.
Nothing is reserved: every eligible invitee can be notified and the first successful
ordinary booking wins.

## Group events

Create/update event types with `bookingMode: "group"`, `groupCapacity` (2–100),
`allowGuests: false` and individual single-host scheduling. Configuration requires `full`
API-key scope. Omitted update fields preserve saved values; existing future booked work
prevents switching mode. Capacity edits affect new occurrences only. To switch back,
send `bookingMode: "individual"` **and** `groupCapacity: null` in the same update;
omitting capacity preserves it and fails validation. Group occurrences use one shared
location; invitee-chosen and invitee-phone locations are unavailable.

Authorized booking reads/lists represent each seat separately and include `groupSlotId`.
`GET /api/v1/group-occurrences/{id}/attendees`, MCP `get_group_occurrence_attendees` and
CLI `group-attendees` return the private occurrence roster, including answers, booking
status and no-show state. MCP/CLI take `occurrenceId`. Reads allow `full`, `read` and
`bookings` keys, with actual host authority in the current organization. Non-host team
owners/admins need a browser session; MCP OAuth has the same host-only boundary.

Attendee reads default to active (confirmed) seats. REST query parameters and MCP/CLI
JSON inputs accept `status: "active" | "cancelled" | "all"`, `limit` (1–100, default 25),
and `offset` (0–10000, default 0). Responses include `pagination: {limit, offset, hasMore}`;
advance offset by limit while hasMore is true, preserving filters. Ordering is booking
creation time then booking ID. Each page is a snapshot; bookings/cancellations between
requests can move rows, so restart at offset 0 to refresh. `activeSeats` always describes
the whole occurrence. Example CLI input:
`{"occurrenceId":"OCCURRENCE_UUID","status":"cancelled","limit":25,"offset":0}`.

`POST /api/v1/group-occurrences/{id}/cancel`, MCP `cancel_group_occurrence` and CLI
`cancel-group` cancel the whole future occurrence. MCP/CLI take `occurrenceId` and
optional `reason`; REST takes optional `reason` in JSON. Keys need `full` or `bookings`.
Ordinary booking cancellation still cancels only one seat. Public and invitee-management
reads never return the roster or sibling answers. See [group events](https://hourmere.com/docs/group-events)
for setup, privacy and limitations.

Public pages show remaining seats, never the roster. Each seat receives its own mail and
calendar invitation. Single-host group waitlists use ordinary verified, unreserved opening
notifications; a full occurrence does not offer a waitlist if other selected times are open.
Guests, multiple-seat purchases, collective/round-robin groups and group checkout are unsupported.

中文：名单默认仅含有效座位；`status` 可为 `active`、`cancelled` 或 `all`，
`limit` 为 1–100（默认 25），`offset` 为 0–10000（默认 0）。REST 用查询参数，
MCP/CLI 用 JSON，按返回的 `pagination.hasMore` 翻页。切回个人模式须同时传入
`bookingMode: "individual"` 与 `groupCapacity: null`。群组每场共用一个地点，
不允许受邀人选择地点。公开页面只显示剩余座位；单座取消释放座位，整场取消关闭该时间，
每人收到独立邮件。候补通知不保留座位、不自动预约。

Attendee pagination stops at offset 10000; `hasMore` indicates another permitted page,
not whether older retained history exists beyond that bound.

中文：名单翻页最多到偏移量 10000；`hasMore` 表示还有可请求的下一页，
不保证该范围之外没有保留的历史记录。

## Duplicate an event type

Save `{ "id": "EVENT_TYPE_UUID" }` in `duplicate.json`, then run
`hourmere duplicate-event --input duplicate.json` with a `full` API key.
The response contains the new event and its unique booking slug. It copies editable
settings within the current space, with the same owner/admin permission as creation.
Bookings, history, statistics and one-time links are excluded; round-robin activation
starts off. Each successful call makes another copy. After a lost response, use `catalog`
to check before retrying. See [event types](https://hourmere.com/docs/event-types).
