---
title: Recurring bookings
description: Book and manage a series, configure recurring event types, and understand calendar and email delivery.
---

An event type can offer weekly, every-other-week or monthly appointments in one booking.
New series are off by default. Self-hosters can allow new series, and the event owner then chooses which events and
patterns to offer. [Self-hosters](#self-hosters)

## Book a series

1. Open the personal or team booking page and choose the first date and time. In
   **Repeat**, choose **Weekly**, **Every two weeks** or **Monthly by weekday**. Enter
   the total number of appointments in **Number of occurrences**, including the first.
   Monthly repeats on the same weekday's first, second, third, fourth or last appearance
   in each month.
   When the initial date is both the fourth and last, choose which to repeat.
2. Select **Preview dates**. Review every date in the series time zone and, when
   different, your display time zone. The schedule keeps the same local start in the
   event's saved zone when clocks change. Your displayed hour may shift. A generated start in a clock gap is
   unavailable. If the clock repeats, a later occurrence uses the earlier instant;
   for the first date you can choose the offered slot with the offset you want.
3. Apply one duration, location choice, set of answers and guest list to all dates.
   Choose **Confirm series** to book all of them together. Previewing reserves no
   time. If any date cannot be booked, choose a different first time, pattern or count
   and preview again. If availability or event settings change before confirmation,
   use **Check dates again** after a conflict. If the response is lost, retry from the
   same form with the same details.

A series has 2–12 dates, subject to the event's lower maximum. Its last date must be
within 366 local calendar days of today in the saved event zone. All dates must meet
the event's booking window, minimum notice, buffers, host availability and booking
limits. Each occurrence counts separately against ordinary booking limits. The ordinary
maximum of 10 guests besides the booker applies.

中文：在个人或团队预约页选择首场，在 **重复** 中选择每周、每两周或每月的同一星期位置，
并填写包含首场的总场次。系列有 2–12 场，受活动上限和预约窗口约束，最后一场须在活动时区
今天起 366 个日历日内。核对所有日期及两种时区后确认。预览不占位，有一场不可订时整组不会
创建。若确认响应丢失，可用原表单和原信息重试。

## Manage, move or cancel

Save **Manage series** from the booking confirmation, or reopen the private series link
from your email. Reopen that original link if you reload the browser page and it asks
for your link again. Keep the link private. Guests can see their own copy of the series
and permitted meeting links, with read-only access.

From the series page, the booker can choose another time for one occurrence, respond
to a host's request to pick another time, or use **Cancel booking…** to cancel just that
occurrence. An individual move or cancellation leaves every other occurrence in place.
The moved date keeps its original series number and is marked **Updated separately**.
Ordinary [change deadlines](/docs/change-deadlines) and invitee move limits apply.

Use **Cancel this and following** to cancel the selected occurrence and every eligible
higher-numbered occurrence, or **Cancel all upcoming** to cancel all confirmed
occurrences that have yet to start. The original series order applies even after
someone moves a date. Review the affected and unchanged dates. If any targeted member
has reached its invitee cancellation deadline, the request fails as a whole. To move
multiple appointments, move them individually or cancel and create a new series.

The series page loads one extra booking read per upcoming occurrence to show the
booker's controls. These requests share the public manage limit of 30 per minute per
rate-limit address. Repeated refreshes or traffic from others behind the same NAT can
temporarily show **Could not load this occurrence** in place of the controls. Wait for
the minute window to reset, then use **Refresh** in the series page.

中文：预约人可用确认页或邮件中的私密链接管理系列，访客只能查看。可单独改期、取消，
或响应主持人发来的改期请求。也可从指定场次起按原场次编号取消，或取消全部尚未开始的已确认场次。
如有目标场次已到取消截止时间，整次操作失败。管理页为每个未来场次读取一次预约详情，
频繁刷新或共用 NAT 可能达到每分钟 30 次的管理限制，暂时看不到部分场次的操作按钮。等限额恢复后再刷新。

## For event owners and hosts

A personal event owner or team owner/admin can open **Recurring bookings** in the
event editor and select **Allow recurring bookings** while the instance allows new
series. Choose the permitted patterns, confirm the event's IANA time zone and set the
maximum number of occurrences. The enabled maximum defaults to 12. Save the event
type to apply your choices. Clear the checkbox and save to stop offering new series
on that event. Existing series retain their settings and appointments. Changing a
profile zone or reassigning a host leaves the saved recurrence zone in place.

On a collective event, the full required host set must be available on every date.
On a round-robin event, one host must be available for every date. One whole series
counts as one rotation assignment, so equal rotation assignments can mean very
different numbers of meetings. Use a lower maximum count or ordinary booking limits to
control that load. Group seats, paid bookings, one-time links and waitlist redemption
do not support series. Imported bookings block availability and stay read-only.
Daily, yearly, open-ended and custom recurrence rules are unsupported.

Open **Bookings → Booking series** to see series you host in the current space, or
follow **Occurrence … of …** from the member's booking. The series detail shows each
authorized occurrence and its meeting link or status. Use the member's booking page to
move, cancel or request a new time for that appointment. A host can cancel this and
following or all upcoming occurrences when authorized to cancel every target. A team
owner/admin's existing team-list cancellation applies to one booking; that role alone
does not grant series-wide cancellation. For a failed meeting link, use **Retry meeting
link** on series detail when available, or open that member's booking.

Reminders and follow-ups are scheduled per occurrence. Avoid reminder offsets that
differ by the series interval. In a weekly series, a 24-hour reminder for one meeting
can coincide with an 8-day reminder for the next when they are a week apart in elapsed
time. Use a single offset or offsets close together, especially when allowing several
patterns. These messages share the ordinary email budgets.
[Reminders and follow-ups](/docs/reminders-and-follow-ups)

中文：个人活动所有者或团队所有者、管理员可在活动编辑器开启 **允许重复预约**，设置模式、
场次上限和活动时区。轮询系列由同一主持人负责，整组只计算一次轮询分配；可降低场次上限来控制负担。
集体事件要求全部指定主持人每场都可用。主持人可在 **我的预约 → 系列预约** 查看自己负责的系列，
批量取消须有权取消每个目标场次。提醒和跟进按场次发送；避免设置相差一个重复间隔的提醒时间。

## Email and calendar

Hourmere sends one confirmation per recipient with a list of dates and a single
calendar attachment for eligible occurrences. Import it into your calendar as
individual events. Each keeps its own calendar identity, so link updates and
single-date moves can update the matching entry in place. Host attachments omit
each date that the host already receives as a provider calendar copy.

A single-occurrence move or cancellation uses ordinary per-booking mail. A bulk
cancellation sends a summary with the affected and unchanged dates. It includes
calendar cancellations only for affected entries previously delivered to that
recipient. Hourmere also sends a separate calendar cancellation email for each of
those entries. Dates never sent in calendar form appear only in the summary text.

### Automatic conferences

Each occurrence has its own meeting. Without automatic conferences, the series
confirmation is due at booking. With automatic conferences, it becomes due at the
earliest of these three points.

1. All confirmed, still-upcoming original occurrences have a ready or failed
   conference. An occurrence without an automatic conference counts as ready.
2. 30 minutes after the series is booked.
3. The later of the 15-minute mark before the first still-upcoming occurrence and
   the first of these events: that occurrence's link is ready or fails, the occurrence
   starts, or 5 minutes pass after booking. When the first start is imminent, this allows
   a brief wait for its link without waiting past that start.

These are times when the mail becomes due. Worker polling and SMTP delivery can add
delay. Pending dates are marked **Meeting link pending** and failed ones
**No automatic meeting link**. Host copies identify failed dates and give repair
instructions. Guests can see the markers in their confirmation. The series confirmation
is skipped if no confirmed member is still upcoming. The original occurrences send
no separate **Meeting link needs attention** notices.

The series page shows current links and statuses. Hosts also have their own booking
pages and provider calendar copies when applicable. A reminder can carry the current link if it is
still due when that link becomes ready. Cancellations proceed without waiting for meeting
links. A date moved separately uses the ordinary invitation timing and can produce
one ordinary failure notice for that move.

### Link-update rule

Later conference changes can appear in one waiting email per recipient and series.
It covers only changes since that recipient's last delivered report and skips dates
that have already started. A newly ready link can reach all eligible recipients. A
new failure goes to the booker and hosts; a guest gets only eligible link updates.

1. Earlier series summaries for that recipient must finish delivery or reach a final
   outcome first.
2. At least 60 minutes must pass since their last delivered confirmation or link update.
3. At most 3 link updates can be delivered to that recipient for that series in a
   rolling 24-hour period.

An update normally becomes due within an hour of the change. After the third update
in a rolling day, the next can wait up to a day. With SMTP retries, the last of 13
attempts is due about 7 hours and 3 minutes after the first. Delivery on that attempt
can push the link update to about 8 hours and 3 minutes after the earlier email's first
attempt, plus worker delay. Each person's copies have their own schedule. For a
meeting starting soon, open the series page: its link may never arrive in series
mail if the meeting starts before the update can go out.

### Calendar client results

The 2026-12-10 synthetic check covered Google Calendar web, Outlook.com web, and
Apple Calendar 27.0 on macOS 27.2.1 using iCloud calendars. All three showed 12
independent dates at the expected times, updated links in place and applied a
single-date move to the matching event. Apple Calendar applied the single move
automatically.

| Calendar | To apply a bulk cancellation | Result in the check |
| --- | --- | --- |
| Google Calendar web | Import the cancellation summary's calendar attachment. | Removed the affected dates. |
| Outlook.com web | Open each calendar cancellation email and choose **Remove from calendar**. | The mail action removed each affected date. File import alone left the dates busy. |
| Apple Calendar 27.0 | Import the cancellation summary's calendar attachment. | Marked the affected dates cancelled and struck them through. |

Unchanged dates remained in place and the date never delivered in calendar form stayed
absent. The Outlook test used delivered calendar cancellation messages. The Google
and Apple checks used the summary attachment. The Outlook test messages landed in Junk with
a synthetic organizer that differed from the sender. The test left production inbox
placement unmeasured.

中文：自动会议各场有独立链接。系列确认最多等 30 分钟就进入发送队列；所有链接都有结果（已就绪或失败）
或首场临近时，确认邮件可更早进入发送队列。链接待定或失败会在邮件标示。后续更新每位收件人独立排队，至少与上次确认或
链接更新相隔 60 分钟，并受滚动 24 小时内 3 封限制。即将开会时请打开管理页查链接。
批量取消时，Google 日历或 Apple 日历可导入取消摘要附件；Outlook 请打开每封日历取消邮件，
点击 **从日历中删除**。

## For agents

1. Discover the event using its REST [public metadata](/docs/api-conventions#event-type-recurrence),
   MCP `find_available_slots`, or CLI `slots`. Check `eventType.recurrence` in slot
   results for the allowed patterns, cap and governing zone. REST metadata has
   `recurrence` directly. If it is absent, the event does not currently offer series.
2. Use [REST preview](/docs/rest#preview-recurring-dates), MCP `preview_booking_series`
   or CLI `series preview` with `firstLocalStart` containing a numeric UTC offset
   valid in the governing zone, and a rule containing the pattern and count.
   A monthly rule also takes `ordinal` (1–4 or `"last"`) and ISO `weekday`
   (1 for Monday through 7 for Sunday). Present all returned dates and their zone
   to the booker before asking for approval. `canBook` applies to the whole series.
3. Use [REST create](/docs/rest#book-a-series), MCP `create_booking_series` or CLI
   `series book` with the complete `expectedPreview`, matching inputs, authorized
   invitee details and a fresh random request key. Keep the request and key private
   for a transport retry. An exact replay returns the original series' current
   lifecycle state without a new management token, even with admission off.
   Preserve the first result's private token securely.
4. Read as a host with the series ID, or as a booker or guest with the applicable
   series capability. Use [REST reads](/docs/rest#read-booking-series), MCP
   `list_booking_series` / `get_booking_series`, or CLI `series list` / `series get`.
   Use the current revision as `expectedRevision` for changes. Pass the immutable
   `ordinal` for a member move or cancellation; include `rescheduleRequestId`
   when responding to a pending request. For a [tail or whole cancellation](/docs/rest#cancel-booking-series),
   use MCP `cancel_booking_series` or CLI `series cancel` with the scope and a fresh
   random request key. An exact cancellation replay cannot send another summary.
   A single move without a request ID should be verified by rereading after a lost
   response. Guest capabilities only authorize reads. Keep tokens out of logs or
   shared chat.

If create returns `series_unavailable` or `series_changed` (409), fetch a fresh
preview and obtain approval for any changed dates. Never submit just a subset of
the original dates. For a stale management revision, reread and review before
making another change. `calendar_sync_unavailable` (409) and
`series_check_unavailable` (503) mean that the check could not establish safe
availability. `recurrence_not_supported` (400) covers admission off and unsupported
event or request combinations. Wait for `Retry-After` on a series admission cap
response, `rate_limited` (429).

The series cap is 2 committed new series per rolling hour, per actor and event. It
is shared across server processes. An exact replay, validation rejection or failed
commit spends none of that cap. One API key shares its two admissions across all
clients the agent serves for that event. The same applies to a shared OAuth consent.
Anonymous invitees behind the same NAT address share their two admissions per event.
The public booking limiter counts each create as one request; preview uses the
slots limiter. [CLI series examples](/docs/cli#preview-a-booking-series)

中文：代理先通过事件元信息或 `find_available_slots`（CLI `slots`）读取支持的规则，
预览整组并请预约人确认全部日期和时区。创建时提交原预览和随机请求键，响应丢失时精确重放。
管理时读取最新版本号，单场操作使用固定场次编号。每个 API 密钥、OAuth 授权或匿名限流地址
对同一事件每滚动小时只能成功创建两个系列，共用密钥的客户和共用 NAT 地址的访客会共享该限额。

## Self-hosters

`RECURRING_BOOKINGS_ENABLED` defaults to `false`. An unset or empty value follows
the code default. To opt in, set it to `true` in the deployment environment and
recreate the services with `./scripts/compose-up.sh -d --wait`, or restart
a source deployment with the new environment. Check `recurringBookingsEnabled`
from `GET /api/v1/instance`. Event owners must still enable recurrence per event.
[Configuration reference](/docs/configuration)

Set the flag to `false` and recreate or restart the server to stop new admissions.
Public event metadata, the event editor and the booking page hide recurrence. Existing
settings and series continue to work, including read and manage links, occurrence changes, tail or
whole cancellation, pending mail, reminders, follow-ups, calendar jobs, webhooks and
exports. Existing event settings return on authenticated reads. While off, event
owners can clear a saved recurrence setting, resend it unchanged, and edit other
fields. Turning the flag back on uses whatever recurrence settings are still saved.

For deployments behind a proxy, set [trusted proxies](/docs/configuration) correctly
so an anonymous visitor's rate-limit address represents the client. A public IPv4
address or IPv6 /64 is the unit used for anonymous admissions. Separate rates apply
per event and actor.

Series notifications share the existing mail budgets. By default, the invitee recipient
budget is 5 units per rolling hour and 20 per rolling day. The shared instance budget is
100 units per rolling hour. One cancellation summary and its eligible calendar cancellation emails
share one unit per recipient and role. If a summary is suppressed, its companion
emails are skipped. Earlier or unrelated mail, reminders that coincide, and several
series whose confirmations or cancellations land together can use the budget and
suppress later mail, including cancellations. Check the series and member pages for
current scheduling and link state. Provider copies can lag or fail independently
of a committed series. Team-wide booking lists and team exports currently omit
series fields. [Email abuse controls](/docs/notifications#email-abuse-controls) ·
[Series mail budget analysis](https://github.com/hourmere/hourmere/blob/main/docs/recurring-bookings.md#mail-budget-proof)

中文：`RECURRING_BOOKINGS_ENABLED` 默认为 `false`，留空或未设置都采用代码默认值。
要启用新系列，请将其设为 `true`，用 `./scripts/compose-up.sh -d --wait` 重建容器，或更新环境并重启源码部署的服务。
核对 `GET /api/v1/instance` 中的 `recurringBookingsEnabled`，再由活动所有者开启相应活动的周期预约。
关闭准入后，已有系列的链接、管理、日历任务和通知继续工作。邮件与其他业务共用限额，可能延迟
或被抑制，包括取消邮件，可在系列页核对最新状态。
