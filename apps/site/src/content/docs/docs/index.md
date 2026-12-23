---
title: Documentation
description: Run Hourmere yourself and connect booking clients through REST or MCP.
---

Hourmere is in early development. These guides describe the current source tree; there is
no stable release yet; the open-source release is planned for **2026-11-30**. Hourmere Cloud
is an [invitation-only preview](/#faq) with sign-ups closed.
The website at hourmere.com is separate from your Hourmere instance.

- [Cloud plans](/docs/cloud-plans) covers space limits and how to check which
  features are available. [云端套餐与空间权益](/docs/cloud-plans#简体中文)
- [Self-host with Docker Compose](/docs/self-hosting): install, configure email and a proxy,
  split workers, back up and upgrade.
- [Cal.com / cal.diy import](/docs/calcom-import): preview and apply local-only busy records,
  inspect limits and overlaps, and recover an incomplete selection.
- [Install the app](/docs/install-app): add Hourmere to your home screen and understand
  its offline notice and privacy boundaries.
- [Delete an account or team](/docs/account-deletion) covers ownership, export, deadlines
  and recovery. [删除账户或团队](/docs/account-deletion#中文操作指南)。
- [Configuration reference](/docs/configuration): environment variables and Compose behavior.
- [Troubleshooting](/docs/troubleshooting): email delivery, workers, HTTPS, DNS and database
  startup failures.
- [Compare scheduling options](/docs/comparison): deployment, agent access and the current
  limitations of Hourmere alongside Calendly, Cal.com and Cal.diy.
- [Availability and working hours](/docs/availability): copy hours between days and save
  weekly hours and date overrides together.
- [Multiple meeting lengths](/docs/multiple-durations): configure the offered lengths and
  default, and learn how invitees choose and reschedule.
- [Manage event types](/docs/event-types): start with a connected meeting service,
  duplicate settings and enable or disable booking links from the list.
- [Booking limits](/docs/booking-limits): set daily, weekly and monthly allowances in
  the editor, REST, MCP or CLI.
- [Reschedule and cancel deadlines](/docs/change-deadlines): stop invitees from moving or
  cancelling through their link shortly before the start; hosts are not limited.
- [After-booking redirects](/docs/after-booking): offer a Continue link with explicit
  parameter, privacy and embed permissions.
- [One-time booking links](/docs/one-time-links): create, list and revoke private links
  through the editor, REST, MCP or CLI, with the booking URL shown once.
- Use [routing forms](/docs/routing-forms) to ask questions and direct each invitee to a
  booking or a message. Routing is on by default. Turn it off with
  `ROUTING_FORMS_ENABLED=false` and a server restart. For REST, MCP and CLI examples,
  see [routing forms for agents](/docs/routing-forms-api).
- [Reminders and follow-ups](/docs/reminders-and-follow-ups): choose email times, recipients
  and optional host notes, with delivery limits and configuration examples.
- [Troubleshoot availability](/docs/availability-troubleshooting): see why a time cannot be
  booked, from the admin, REST, MCP or CLI.
- [Share available times in email](/docs/open-time-snippets) covers picking times in the
  dashboard, pasting direct booking links, and generating snippets through REST, MCP or CLI.
- [Custom booking domains](/docs/custom-domain-setup) explains how to connect a subdomain
  and check DNS on enabled installations. [自定义预约域名](/docs/custom-domain-setup#简体中文)
- [REST quickstart](/docs/rest): create an API key and find, book and manage a time slot.
- [CSV booking export](/docs/booking-export): download a bounded date range for reporting,
  with personal-owner and team-administrator permissions.
- [Departure booking handoff](/docs/booking-handoffs) covers replacement proposals, private
  participant decisions and team administrator controls.
- [MCP quickstart](/docs/mcp): connect a client with an API key and use the booking tools.
- [Google Calendar](/docs/google-calendar): configure separate calendar authorization and
  choose busy-time calendars and a booking destination.
- [Microsoft Calendar](/docs/microsoft-calendar): register an Entra application, connect
  Outlook and choose calendars for busy-time conflict checks and booking copies.
- [SCIM provisioning](/docs/scim): connect an identity provider, manage mapped child-team
  rosters and test the rollback procedure.

- [Marking no-shows](/docs/no-shows): record private attendance per invitee or guest.
- [Recurring bookings](/docs/recurring-bookings) covers booking and managing a series,
  event-owner settings and self-hosted admission.
- [Booking waitlists](/docs/booking-waitlist): let invitees confirm an empty period and
  receive notification when a matching time opens; manage entries in the editor, REST,
  MCP or CLI. Available in full to self-hosters.

- [Create and manage meeting polls](/docs/meeting-polls): propose times, invite voters,
  review responses and schedule a meeting in the app or through REST, MCP or CLI.
- [Voting in a meeting poll](/docs/meeting-poll-voting): verify your email, submit or
  withdraw a ballot, and understand who can see your choices.

## Navigate the admin app

Use the main navigation for event types, availability, bookings and booking activity.
Find **Conference accounts**, **Calendars**, **API keys** and **Connected apps** under
**Integrations**. On a phone or narrow tablet, scroll the main tabs sideways and open
**Integrations** below them. You can still use existing bookmarks for each page.

Open the **Account menu** from the initials button at the bottom of the sidebar to see
your email, choose an interface language or sign out. On a narrow screen, the same
button sits beside **Integrations** below the tabs. Use Tab to move through the menu
and Escape to close it and return focus to the initials button.

中文：主导航可打开活动类型、可用时间、预约和预约统计。会议账号、日历、API 密钥及已连接应用位于
**集成**分组。窄屏上可横向滚动主导航，并在下方展开集成列表。打开侧栏底部的**账户菜单**可查看邮箱、
切换界面语言或退出登录。窄屏上的账户按钮位于**集成**旁。按 Tab 可在菜单内移动，按 Escape 可关闭菜单并返回按钮。

## Create an event type

Open **Event types**, then **New event type** in your Hourmere instance. Start with four
things: **Title**, **Booking link**, **Duration (minutes)** and **Where the meeting happens**. The link follows your title and
meeting length until you edit it yourself. Choose a 15, 30, 45 or 60-minute duration
preset, or enter a custom whole-minute duration. A location can be left unset; phone, address
and meeting-link choices ask for the details needed for that choice.

The other settings are grouped in closed disclosures. Open a group to configure
availability, booking limits, notice and buffers, multiple meeting lengths, additional
locations, hosts, questions, guests, notifications, waitlists or the after-booking redirect.
You can create immediately using the existing defaults, then adjust these settings later.
See [creating and editing event types](/docs/event-types) for the complete walkthrough,
connected-service defaults, list actions and copying rules.
A team event initially selects you as its host. Availability still depends on the host's
configured working hours; creating an event does not create a schedule.

When editing, groups with saved non-default values open automatically so you can review
them. Closing a group keeps its values. A validation error in a closed group opens that
group and moves focus to the affected field. Saving a title change preserves other saved
configuration, including settings configured through REST, MCP or CLI.

### Notice, booking window and buffers

In the notice and buffer settings, choose **Minutes**, **Hours** or **Days** for minimum
notice, the booking window, and the buffers before and after a meeting. On opening an
event, a minute-based value uses the largest unit that expresses it as a whole number:
1440 minutes becomes 1 day, 120 minutes becomes 2 hours, and 90 minutes stays 90 minutes.
Zero stays in minutes. A saved booking window opens in days; an empty window has no limit.

Changing only the unit changes the display, not the saved value, and does not mark the
form as changed. Saving an unchanged editor reports that there are no changes and sends no update. Saving another field omits
untouched timing settings, so a timing setting
changed concurrently through the API is preserved. The selected display unit is not saved.

| Setting | Stored unit and inclusive range |
|---|---|
| Default duration | 1–1440 whole minutes |
| Minimum notice | 0–525600 whole minutes |
| Buffer before / after | 0–1440 whole minutes each |
| Booking window | 1–3650 whole days, or empty for no limit |
| Invitee reschedule / cancel deadline | 1–525600 whole minutes each, or empty for no deadline from that setting |

Unit conversion uses 60 minutes per hour and 24 hours per day. The booking window still
counts calendar days in the host's schedule time zone, including across daylight saving
time changes; its hour/minute display does not turn it into an elapsed-time window.
Decimal input is accepted only when it resolves exactly to whole stored minutes, or
whole stored days for the booking window: for example, 1.5 hours is 90 minutes. Switching
a value such as 1 minute to hours may display a rounded decimal, while its exact stored
value remains unchanged until you edit it.
Fractional-day booking windows and sub-minute notice or buffers are not supported.
Validation uses these stored ranges and shows the permitted range in your selected unit.
Minimum notice and buffers use elapsed minutes. A 1-day notice means 1440 minutes,
including on a 23-hour or 25-hour local day; a 1-day booking window instead adds one
calendar day in the host schedule zone. If that local end time falls in a daylight-saving
gap, it moves forward by the gap length. Meeting duration is elapsed minutes too.
The invitee reschedule and cancellation deadline fields remain minute-only inputs; their
[effective deadline rules](/docs/change-deadlines) are separate from minimum notice,
which controls the new times offered for booking or rescheduling.
See [multiple meeting lengths](/docs/multiple-durations) to offer more than one duration.

After saving, use **View and share** to open or copy the saved booking link. Round-robin
pools still require explicit activation. These form changes are included in self-hosting;
REST, MCP and CLI defaults and permissions are unchanged. Group seats and paid-booking
configuration remain unavailable in the editor, as described below.

## Review bookings

**Bookings** lists meetings you host in the current space. In a team space, owners and
admins can select **View all team bookings** to open the separate team list.

中文：**预约** 只显示你在当前空间主持的会议。团队所有者和管理员可选择 **查看团队所有预约** 打开团队列表。

Choose **Upcoming**, **Past** or **Cancelled**. Upcoming includes meetings still in
progress (their end is after the time the view opened), in ascending start order. Past
uses end times at or before that instant, newest start first. These two time views also
include cancelled bookings. Cancelled shows only cancelled records at any date, newest
start first, including the old records of rescheduled meetings. **Rescheduled** and
**View rescheduled booking** distinguish an accessible successor from an ordinary
cancellation. Equal start times are ordered by booking ID. Use **Load more** for later pages.

**Search bookings** matches part of the booker's name or email, or the current event-type
title. It ignores case according to the database locale, but does not fold accents:
`Jose` does not match `José`. It does not search guests, answers, notes or deleted event
titles. Search runs after a brief typing pause or immediately on Enter; Escape clears it.
The search follows you between views and is saved in the URL. It searches all matching
bookings you host in the current space, not just loaded rows. Text is limited to 100
UTF-16 code units; `%`, `_` and `\` are literal characters. CSV export is offered only
without a search because exports do not accept the search filter.

中文：**即将到来**和**过去**按结束时间分组，也包含已取消的预约；**已取消**只显示取消记录，
包括改期前的旧记录。搜索支持预约人的姓名、邮箱和当前活动标题的部分文字，不搜索同行者、
回答或备注。大小写按数据库区域设置忽略，但重音符号不折叠；切换视图保留搜索条件。

In **Bookings**, select an event title to open its detail. On wide screens the detail
slides in from the right over the list; on phones it replaces the list as an ordinary page,
with the app navigation still available. **Team bookings**
uses the same view for owners and admins, with its existing limited team information
and actions. Close the detail to return to your view, search, loaded pages and scroll
position. Attendance and booking changes made there update the retained list.

Use **Previous booking** and **Next booking** to follow the current filtered list order.
The next page loads when needed; controls are unavailable at the ends. Opening adds one
browser history entry, and stepping replaces that entry, so browser Back returns to the
list. Copy the detail URL to open it later: a direct visit or reload shows the ordinary
full detail page without a background list or previous/next controls.

The desktop detail is a modal dialog: focus moves inside when opened, and Tab and
Shift+Tab stay within its controls. The list stays visible behind it, but cannot receive
keyboard or pointer input until the detail closes; this keeps covered controls out of
the keyboard path. Closing returns focus to the original row. Escape closes the detail when a nested form or text field is not using that key;
there are no arrow-key shortcuts. The slide respects reduced-motion preferences.

List position is kept only during the current in-app visit, not after a reload. Results
are loaded with the current filters rather than a fixed server snapshot, so concurrent
changes can affect later pages. Team bookings has date/status/order filters but no text
search. Team detail keeps the loaded list snapshot until a list refresh; a fresh access
check still runs when selecting a booking, and writes recheck its current state.
Direct links retain all existing access checks; unavailable bookings show the
usual error without discarding the retained list. This interface is included in
self-hosting and does not change REST, MCP or CLI operations.

If you host recurring bookings in the current space, use **Booking series** in
**Bookings** or follow the occurrence label on a booking. Series detail opens the current
booking for each occurrence, even after a move. Use that booking's controls to move it,
ask the invitee to choose a new time, or cancel it individually. Series detail shows ready
meeting links, including for meetings in progress, and lets the conference organizer retry
failed links when eligible.

Use **Cancel this and following** to select by the original occurrence order, or
**Cancel all upcoming** to select the whole series. Only confirmed meetings that have
yet to start are cancelled. The result shows how many visible occurrences were cancelled
and how many stayed unchanged.

中文：如果你在当前空间主持系列预约，可通过 **预约** 中的 **系列预约** 或场次标签查看系列。
每个场次指向当前预约，改期后也一样。可在单场预约中改期、请受邀人另选时间或取消。
系列详情显示已就绪的会议链接（含已开始的会议），符合条件的会议组织者可重试生成失败的链接。
取消本场及后续场次按原始序号选择，也可取消所有未开始的场次。只有尚未开始且已确认的场次
才会被取消。操作结果显示可见场次中已取消和未变更的数量。

### Cancel or move a booking

Open a future confirmed booking you host, then use **Reschedule**, **Request reschedule**
or **Cancel booking** in its detail. A direct move checks available times and creates a
replacement booking; the original becomes cancelled. A request instead leaves the original
time booked while the invitee decides; see [requests and expiry](/docs/request-reschedule).
Cancellation accepts an optional reason and sends the usual cancellation notifications.
It frees the time (or just the group seat). The invitee needs to book again. If the event
still has a shareable public page, use **Copy booking link** to send them its address.
These actions are unavailable for imported read-only records and after the meeting starts.
Host moves and cancellations bypass invitee [change deadlines](/docs/change-deadlines),
but requests cannot be sent after the effective invitee reschedule deadline.

Attendance is separate: after the scheduled start, mark or clear each attendee's no-show
in the row or detail. It is private and sends no email; see [no-shows](/docs/no-shows).
Team owners/admins use the team view's limited actions; team administration alone does
not grant host rescheduling or reschedule-request authority through REST, MCP or CLI.

中文：主持人可在未来且已确认的预约详情中直接改期、请求受邀人另选时间或取消预约。
直接改期会创建替代预约，改期请求在受邀人回答前保留原时段。取消会释放时段或团体席位，
不会自动改期。受邀人需重新预约。如果活动仍有可分享的公开页面，可选择 **复制预约链接** 发给受邀人。
缺席标记是开始后的私人管理记录，
不会发送邮件，也不会取消预约。导入记录仍需在原系统管理。

### Hand off a departed host's booking

On instances with handoff enabled, owners and admins can preview and confirm a replacement
in **Team bookings** after the original host leaves. The booker and every guest must accept
the same proposal version before the team can confirm the handoff. See the
[departure booking handoff guide](/docs/booking-handoffs) for the complete steps.

中文：启用预约交接后，团队所有者及管理员可在**团队预约**中试算和确认离队主持人的预约交接。
请参阅[交接操作指南](/docs/booking-handoffs#中文操作指南)了解如何发出提议并收集全员同意。

### Cancel multiple team bookings

On instances that [enable bulk cancellation](/docs/configuration#server-and-database),
team owners and admins can open **Team bookings**, apply the desired filters and select up
to 25 upcoming confirmed bookings from the current page. **Show more bookings** moves the
selection to the newly loaded page, even though earlier rows stay visible. Refreshing the
list, changing filters or sort order, or switching teams clears the selection.

Review the team, time zone, selected count and each booking before confirming. The preview
shows which bookings can be cancelled and explains each skip. Bookings with online
payments and imported records are skipped. The confirmation button shows how many bookings
are eligible. Cancellation is permanent, queues the usual notifications as applicable,
and only proceeds for bookings that are still eligible when processed.

An accepted batch continues when you close its progress view. Return to the same team in
the current tab to view the result again. If the submission response is lost, check the
batch status and use the offered retry to resend the same confirmation. When processing
ends, the list refreshes and the result shows what happened to each selected booking. To
retry any unsuccessful booking that is still eligible, select it again and review a new
preview.

中文：实例启用批量取消后，团队所有者和管理员可在**团队预约**中应用筛选条件，
从当前页勾选最多 25 条尚未开始且已确认的预约。加载下一页、刷新列表、更改筛选条件或排序、
切换团队都会清除选择。确认前请核对团队、时区、选择数量和每条预约的取消资格。涉及在线付款的预约和导入记录会跳过。
取消无法撤销，系统会按原有规则将通知排入队列，并在处理每条预约时再次检查资格。
批次受理后，关闭进度窗口不会停止处理。可在同一标签页返回原团队查看结果。
若提交未收到响应，请先查看该批次状态，再按界面提示重试同一次确认。
处理完成后列表会刷新，逐条结果会保留。若要重试仍符合条件的预约，请重新勾选并确认新的预览。

## Known limitations

- [Microsoft Calendar](/docs/microsoft-calendar#known-limitations) supports Outlook booking
  writeback and Teams meetings for single-host event types. Real-tenant Teams acceptance is pending.
- Event-type timing units are a web display preference and are not persisted. Notice and
  buffers require whole minutes; booking windows require whole calendar days, even when
  shown in hours or minutes. REST, MCP and CLI retain their existing units.
- [Audit events](/docs/audit-log) are recorded only for the management changes listed
  there. Owners and admins can read and filter them; export is not available yet.
- Prebuilt image installs have no runtime switch to disable app installation or the
  offline shell. Changing `VITE_PWA_ENABLED` requires rebuilding from source and replacing
  the deployed image; see [conversion steps](/docs/self-hosting#turn-off-app-installation).
- Hourmere does not send Web Push notifications. The [Web Push assessment](/docs/install-app#web-push-assessment)
  covers browser support, self-hosting dependencies and the proposed opt-in pilot.
- Organization single sign-on is on by default. It is available without a paid-plan requirement.
  Teams configure a provider and enable enforcement separately. Operators can turn OIDC or
  SAML off with `SSO_OIDC_ENABLED=false` or `SSO_SAML_ENABLED=false`. SAML sign-in starts at
  Hourmere and requires signed, unencrypted assertions. See the [single sign-on guide](/docs/sso). The
  [SSO design](https://github.com/hourmere/hourmere/blob/main/docs/sso.md) covers
  self-hosting, linking, enforcement and the implementation sequence.
- [Make](/docs/make) recipes require manual assembly; no import-verified blueprint or native
  Hourmere Make app is shipped. Verify signed webhooks before any downstream action.
- The [n8n community node](/docs/n8n) supports self-hosted installations. n8n Cloud
  installation requires verification by n8n. Downstream effects need durable idempotency.
- [Zapier](/docs/zapier) is not yet published in the Zapier directory. The source app
  can be deployed privately with your own Zapier account.
- Booking workflows are enabled by default, including on self-hosted instances.
  Operators can pause them with `WORKFLOWS_ENABLED=false`. Existing reminders, follow-ups
  and signed booking webhooks continue to work. See the [configuration reference](/docs/configuration#email-and-registration)
  and [workflow operating guide](https://github.com/hourmere/hourmere/blob/main/docs/workflows.md#operating-guide).
- [Cal.com imports](/docs/calcom-import#known-limitations) create inactive drafts and read-only
  local busy records. Same-owner incremental completion is unavailable; group-slot overlaps
  block the batch, while daily/weekly/monthly limit differences are reported as warnings.
- [Slack notifications](/docs/slack) support one incoming-webhook destination per organization,
  minimal booking data and at-least-once delivery; duplicate messages are possible.
- [Signed booking webhooks](/docs/webhooks) use the endpoint list for lookup. To verify a
  receiver, trigger a subscribed booking event and inspect delivery history.
  中文：从列表查找签名 Webhook 端点。验证接收端时，请触发已订阅的预约事件并查看投递历史。
- [Booking limits](/docs/booking-limits) apply per event type and actual host, across
  all meeting lengths. Organization-wide quotas and rolling windows are unavailable.
  Lowering a limit does not cancel existing bookings.
- [Reschedule and cancel deadlines](/docs/change-deadlines#known-limitations) are whole
  minutes before the start and are not yet stated in emails. Changing them never updates
  existing bookings.
- [Availability drafts](/docs/availability#known-limitations) have no autosave or automatic
  conflict merge; use the combined API for atomic edits with version checks. Schedules
  allow at most 10,000 date overrides, including past dates.
- [Booking waitlists](/docs/booking-waitlist#known-limitations) support one-on-one
  single-host types at the default meeting length. Nothing is reserved; the first
  successful ordinary booking wins, and email delivery is not guaranteed.
- [Meeting polls](/docs/meeting-polls#known-limitations) offer up to 20 times and 40 voting
  places. They do not reserve time, select a winner automatically, or support group seats,
  paid checkout or one-time links. Voter pages show the originally chosen time after
  scheduling. Email requires working SMTP and a worker, and terminal poll history stays
  until the poll, its linked booking or the space is deleted.
  中文：会议投票最多提供 20 个候选时段和 40 个投票名额。投票不预留时段，不自动选出时间，也不支持团体名额、付费结账或一次性预约链接。投票人页面保留最初选定的时间。投票邮件依赖 SMTP 和后台工作进程。已结束的投票记录会保留，直至删除投票、关联预约或所属空间。
- CalDAV (including iCloud, Fastmail and Nextcloud) is not available to connect yet.
  The [design and internal connection foundation](https://github.com/hourmere/hourmere/blob/main/docs/caldav.md)
  includes internal busy-time sync and conditional booking writes, with no production
  worker registration or UI/API/MCP/CLI access. Real-account acceptance
  is still pending; see the [operator note](/docs/self-hosting#caldav-foundation).
- Paid bookings support Stripe Checkout, automatic refunds and read-only reconciliation
  in Stripe test mode after operator opt-in. [Paid bookings](/docs/payments).
- [Requests to choose another time](/docs/request-reschedule) retain the original booking
  until it is moved or cancelled. Expiry keeps it confirmed; imported and group-seat
  bookings do not support requests.
- [Branding settings](/docs/branding) apply the owning space’s logo and colours to
  booking pages, embeds and HTML booking emails. Only eligible Cloud Pro and Team
  spaces hide the booking footer credit.
- [CSV exports](/docs/booking-export) require a range of at most 366 elapsed days and
  permit one active export per organization. Each process also permits one export per
  user and two exports total by default (`export_user_in_progress` / `export_busy`);
  these concurrency limits are per process, not cluster-wide. Files contain personal data; there is no
  scheduled export or automatic delivery. Answers use a JSON column.
- [Group events](/docs/group-events) can be configured in the editor and REST/MCP/CLI,
  with one host and 2–100 seats. Public booking pages and inline, popup and manual iframe embeds show exact seats
  remaining beside each offered time. Full occurrences are omitted. The public slots API
  adds `seatsRemaining` and `capacity` only for group times; these are aggregate totals,
  with no attendee names, addresses or seat identities. Counts are a snapshot, not a
  reservation. If another visitor takes the last seat, the page asks you to choose another
  time and keeps your form entries. Cancellation or moving a seat releases its place; a
  refreshed availability request shows it again if admission is still allowed.
  When the existing waitlist is enabled, an empty selected window uses that same waitlist;
  a window with free seats does not offer enrollment. No seat is reserved by joining it.
  The invitee reschedule picker still lists new available occurrences only; it does not
  display remaining seats or offer other already occupied group occurrences. Moving or
  canceling a seat nevertheless updates the counts on the public booking page.
  Existing occurrences retain
  their shared location, schedule and conference settings when event settings change, and
  continue accepting seats until full, subject to current booking cutoffs and usable pinned
  conference resources. Later time off, external-calendar conflicts and stale calendar sync
  do not block additional seats or moves into an existing occurrence; the host must cancel
  it to stop admission. New occurrences check current time off, calendar conflicts and sync
  freshness as well as the edited settings. A full occurrence gives
  the same error for existing and unknown email addresses; exact request replays still work.
  With spare capacity, duplicate-email rejection does not guarantee membership privacy:
  a different email address can create a real seat and its notifications. Every refusal
  that does not create a seat (mismatched location options, cutoffs, an unusable pinned
  Zoom or Google Meet resource) returns the same error whether or not the email address
  already holds a seat.
  Host occurrence mail drains batches of four for up to 230 seconds per worker run;
  remaining due messages stay durable for the next run, subject to reminder expiry,
  the instance email abuse budget and delivery retries.
- Public booking and sign-in pages have no CAPTCHA; invitee/guest email addresses remain
  unverified. [Email abuse limits](/docs/notifications#email-abuse-controls) apply per
  instance/database; separate instances do not share budgets. Per-IP request limits remain
  in process memory, except the additional durable booking-waitlist admission limits.
- [Microsoft Calendar](/docs/microsoft-calendar) incrementally updates busy-time snapshots and
  creates new booking copies. It updates the original copy after rescheduling and removes it
  after cancellation. [Microsoft sign-in](/docs/configuration#sign-in-with-microsoft) and
  calendar connections have not had real-account acceptance.
- [Automatic Zoom](/docs/automatic-zoom)
  supports personal event types and individual team event types with one actual host;
  collective and round-robin event types are unsupported.
- [Meeting location choices](/docs/location-choices) support up to five distinct kinds
  in the editor, REST, MCP and CLI. Rescheduling preserves the original choice.
- [Multiple meeting lengths](/docs/multiple-durations) share one set of hosts, location
  and booking rules; per-length overrides are unavailable. Web rescheduling keeps the
  original length; changing it requires REST, MCP or CLI.
- [Calendar RSVP replies](/docs/notifications#email-headers-mime-and-replies)
  are off by default. Even when a host can see a reply, declining in a calendar does not cancel an Hourmere booking.
  Use Hourmere's cancellation action. Operators should [monitor the organizer mailbox](/docs/self-hosting#handle-calendar-replies).
- [Follow-ups](/docs/reminders-and-follow-ups) use the scheduled end regardless of
  attendance. Invitees cannot stop them after the meeting starts; cancel in Hourmere
  before the start. Mail limits can permanently suppress a message.
- [No-show marks](/docs/no-shows) are manual and private. They do not suppress follow-ups.
  [Booking activity](/docs/analytics) counts current marks per day; per-host breakdowns,
  rates and attendance exports are not yet available.
- PostgreSQL 18+ is required for `uuidv7()`; [PgBouncer is unsupported](/docs/configuration#server-and-database).
  The [upgrade notes](https://github.com/hourmere/hourmere/blob/main/CHANGELOG.md#upgrade-notes)
  cover the database version requirement.
- Hourmere must be served at the root of its own host name (no path prefix) in every deployment.
  [Bundled Caddy](/docs/self-hosting#prepare-the-host) additionally requires ports 80/443,
  an HTTPS host name without a port, and an IPv4-only ingress network.
- [Rate limiting](https://github.com/hourmere/hourmere/blob/main/apps/server/src/rate-limit.ts)
  uses in-process memory at the transport layer; multiple web replicas multiply the limits.
  Waitlists additionally enforce durable mailbox, event and trusted-IP admission budgets. Run a single web process;
  a [separate worker](/docs/self-hosting#run-workers-separately) is supported.
- [Public booking pages and emails](/docs/interface-languages) support English,
  Simplified Chinese, German, French, Spanish and Brazilian Portuguese. Account and sign-in interfaces support English and
  Simplified Chinese. Missing translations fall back to English;
  dates use the active language with the existing time-zone rules.
- [Schema downgrade is not automatic](/docs/self-hosting#upgrade-and-roll-back). Some
  migrations are not rolling-upgrade safe: stop all old app and worker processes as required
  by the [migration notes](https://github.com/hourmere/hourmere/blob/main/docs/data-model.md#changing-the-schema)
  and [calendar-email upgrade notes](/docs/notifications#identity-and-recipients).

## More guides

Explore these detailed guides:

- [CLI](/docs/cli): use the booking tools
  from a terminal with an API key.
- [Booking webhooks](/docs/webhooks):
  configure signed delivery and retries.
- [Make](/docs/make): connect booking webhooks to Sheets or Slack, or create bookings with HTTP.
- [n8n](/docs/n8n): automate bookings with actions and signed triggers in self-hosted n8n.
- [Zapier](/docs/zapier): connect booking triggers, actions and searches through a
  private integration.
- Team scheduling: [collective meetings](/docs/collective-scheduling)
  and [round-robin pools](/docs/round-robin-scheduling).
- [Automatic Google Meet](/docs/automatic-google-meet)
  and [automatic Zoom](/docs/automatic-zoom):
  configure explicit meeting creation and recovery.
- [Notifications and background jobs](/docs/notifications):
  understand delivery, retries and calendar invitations.

The software is licensed under AGPL-3.0. File bugs and feature ideas in
[GitHub Issues](https://github.com/hourmere/hourmere/issues). Report vulnerabilities privately
to [security@hourmere.com](mailto:security@hourmere.com) or through the repository's
[Security tab](https://github.com/hourmere/hourmere/security/advisories/new).
