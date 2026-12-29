---
title: Notifications and background jobs
description: Understand booking and sign-in email delivery, calendar invitations and background workers.
---

Booking emails (confirmed, rescheduled, cancelled, reminder and follow-up) are sent by a background job,
never from the request that changed the booking: a slow or broken mail server must not slow
down or fail a booking, and a failed send must be retried.

The pieces: the job infrastructure (`@hourmere/jobs`), the worker process role, the email
templates and calendar invitations (`@hourmere/mail`), the notification job and the queueing
helper (`@hourmere/notifications`), the `booking_notifications` table, and the booking
services ([`packages/scheduling/src/bookings.ts`](https://github.com/hourmere/hourmere/blob/main/packages/scheduling/src/bookings.ts)), which queue the jobs in the transaction of
every booking change, whether it came over REST or MCP (last section).

## Team deletion notices

Team deletion and cancellation queue a separate private email per member with the
receipt and UTC deadlines. If recovery overtakes delivery, the cancellation notice
includes the original request time and deadlines and the stale warning is discarded.
Future team bookings use the normal private cancellation outbox. Invitees and guests
receive no information about the deletion. Recovery does not undo cancellations.

## Booking email branding

Booking, reminder, follow-up, reschedule-request, waitlist and group-host HTML emails use
[branding](/docs/branding) from the organization that owns the booking or event. Personal events use their
personal workspace brand; team events use their team brand, even when a host also belongs
to other teams. Branding is read at delivery time. Plain text and calendar invitations
remain unchanged, and sign-in and account emails keep the Hourmere theme.

Uploaded logos travel as inline PNG attachments referenced by Content-ID. Rendering never
fetches a remote image and adds no tracking pixels. Logos have explicit dimensions and fit
within 160 × 64 pixels; an email client may hide inline images or show them as attachments.
Colors are validated again and adjusted for readable text on the email's light background.
Missing or invalid colors retain the default Hourmere theme. Emails request light mode;
clients that force dark mode may recolor them, so an exact brand-color match is not guaranteed.

## Phone location privacy

For phone locations, booking emails and calendar invitations state who calls whom. A phone
number collected from the invitee is included only for hosts and that invitee. Guests receive
“Phone call — the host will call the invitee” without the number, including confirmations,
reschedules, cancellations and reminders. Configured reminders use the same recipient policy;
follow-ups contain no meeting location. The booking's saved location-option snapshot determines
this policy even after the event type is edited or the booking is rescheduled. Host-provided
phone numbers remain shared with attendees so they can call the host. Ordinary provider calendar
copies remain host-only busy-time records and do not currently include meeting locations.

## Requests for another time

[Host reschedule requests](/docs/request-reschedule) send the booker a private management
link. Self-hosted instances include the optional plain-text note in the body only.
Cloud omits the note from email. Guests do not receive the request.
The ordinary reschedule confirmation tells hosts when a time is chosen; expiry sends a
host notice while keeping the original booking. Request generations deduplicate delivery
and superseded requests are skipped. Existing mail budgets and retries apply.

## Group occurrence host mail

Group occurrence host mail is drained in batches during each minute's worker run;
the batch size does not limit an instance to four messages per minute. The worker
starts new attempts for up to 230 seconds, leaving time for a bounded SMTP attempt
before its five-minute job expiry. A batch that makes no progress (for example, because
all selected rows are locked by another transaction) ends the run instead of repeatedly
polling those rows. Remaining rows stay durable for the next run.
Shared instance hourly mail limits (including the host reserve), per-message receipts,
coalesced calendar updates, and finite retry limits still apply. Reminders expire at
the occurrence start, so an SMTP outage or a backlog exceeding the worker's time
budget can still prevent delivery before that deadline.

## Imported local bookings

Cal.com/cal.diy imports use durable `source=import` local-only bookings. Their empty
notification snapshots do not authorize confirmation delivery. Every enqueue, retry,
recovery, repair and worker entry checks the persistent policy, including connected
reschedule chains and stale artifacts from before a restart. No mail, ICS, calendar,
conference, webhook or scheduled-message delivery is produced for them. Bounded dispatchers
exclude import-connected records before applying their page limit so ordinary work can
continue behind stale imported intents. See the
[repository operator guide](https://github.com/hourmere/hourmere/blob/main/docs/calcom-import.md).

No-show marks are private attendance metadata. They send no email and do not reschedule,
suppress or recreate reminders or follow-ups. Existing follow-up eligibility still uses
the scheduled end, regardless of attendance. See [marking no-shows](/docs/no-shows).

## Configure reminders and follow-ups

For host steps in the event-type editor, see
[Reminders and follow-ups](/docs/reminders-and-follow-ups).

Protected event-type reads include `notifications`. Set it through event-type creation or
update, `PUT /api/v1/event-types/{id}/notifications`, MCP `set_event_type_notifications`, or
CLI `set-event-notifications`. Personal types require their owner; team types require an
owner or admin. API keys need `full` scope. A save changes only future new bookings and
never sends mail immediately. Existing bookings retain their saved settings, including
when rescheduled.

Each complete value contains `reminders` and `followUps`. Reminders allow up to five rules
before the scheduled start; follow-ups allow up to three after the scheduled end. Offsets
are whole elapsed minutes from 5 to 43200 inclusive. Each rule has a stable `id`, a distinct
offset within its category, and all three recipient flags (`invitee`, `guests`, `host`),
with at least one enabled. Hosts mean the booking's actual assigned hosts. An empty array
disables that category. Omitted settings on creation retain the all-recipient 24-hour
reminder and no follow-ups; omitted settings on update preserve the saved value.

Reminders require their due time to be strictly more than one hour after booking or
rescheduling; a past or too-close reminder is skipped and never sent late to catch up.
Exactly one hour is insufficient: the default reminder is skipped when a meeting is
booked exactly 25 hours before its start. Eligible mail may still be delayed by bounded
delivery retries, described below. UTC elapsed offsets do not move with daylight saving
or display time zones. Follow-ups say only that the
scheduled meeting time has ended, carry no meeting link or calendar attachment, and do
not claim attendance. Declining in a calendar does not cancel an Hourmere booking. There
is currently no invitee stop-follow-ups action after the meeting starts; explain this
before enabling follow-ups.

### Host notes and hosted email abuse controls

Within reminder/follow-up settings, only follow-ups may include optional `hostNote` plain text. New writes normalize CRLF to
LF and strip bidi embedding/isolate controls before checking the 2000 UTF-16 code-unit
limit. Other control characters, including tabs, are refused; LF is allowed. Notes appear
only in the body, HTML-escaped and without generated links. Placeholders such as
`{inviteeName}` remain literal text. Notes never become a subject or mail header.

**Host-written text is sent from the instance's mail domain to invitee and guest addresses
that Hourmere has not verified.** This can expose the operator's sending reputation to
spam or phishing abuse. Notes share the existing booking-mail limits: by default five
messages per recipient per rolling hour, twenty per rolling day, and one hundred
instance-wide per rolling hour for invitee/guest mail. Each role recipient and each rule
counts separately; suppressed mail is never caught up later. These budgets bound volume,
not the trustworthiness of the host's words.

Self-hosted instances default `FOLLOW_UP_HOST_NOTES_ENABLED=true`. Operators can set it to
`false` on every web and worker process and recreate them together. New writes containing
any `hostNote` then fail with `invalid_notifications`; writes without notes remain valid.
The sender also omits notes already saved in booking snapshots, while still delivering the
built-in follow-up. Saved notes are retained, so enabling the switch again permits them
in future unsent follow-ups. No mail is backfilled by changing the switch.

Cloud startup requires `FOLLOW_UP_HOST_NOTES_ENABLED=false` on every role. Cloud
also omits reschedule-request notes and cancellation reasons from email to bookers
and guests, even for queued messages and retries. This leaves host copies, authorized
in-app details and calendar updates unchanged. See [configuration](/docs/configuration#email-and-registration).

The separate Cloud workflow email pilot is off by default. When enabled, it lets approved [Pro and Team spaces](/docs/cloud-plans)
save and preview custom email for the booker only. It requires no opt-in during
booking. Every custom email identifies the host and includes **Unsubscribe**
and **Report abuse**. Either link stops this organization's custom messages to
that mailbox across bookings and leaves essential notices intact. Links expire
after 30 days. If a click cannot be verified, use the action button on the page.
A 24-hour cooldown and rolling sender limits apply. Each mailbox may receive
two custom messages per 24 hours. A booking and its replacements share a lifetime
limit of two messages to one mailbox. Reports, complaints, excessive bounces or
failed sender checks can suspend custom delivery. Self-hosted workflow text continues
to follow the host-notes setting.

中文：Cloud 强制关闭跟进邮件的主持人备注，发给预约者和嘉宾的邮件也会省略改期请求备注和取消原因。
自定义工作流邮件试点默认关闭，仅限获批的 Pro 和 Team 空间向预约者本人发送。每封邮件提供退订和举报链接，
任一操作都会阻止该空间继续向此邮箱发送自定义邮件，不影响必要通知。举报、投诉、退信过多或发件检查失败
都可能导致暂停发送自定义邮件。自托管实例的工作流文案仍由主持人备注开关控制。

## Meeting poll deadlines

While voting is open, a host invitee or verified public-link voter who has yet to vote
can receive one reminder per poll and mailbox. It becomes due 24 hours before the deadline
if that instant is strictly after the poll was created. The reminder includes a voting link and a separate
link to stop reminders. The opt-out page asks for confirmation and works without signing in.
The recipient's ballot stays intact.

The hourly cleanup records closure at the voting deadline and queues a notice for the
creator if they still manage the event. The notice contains the deadline, response count
and an authenticated results link. Closing a poll early does not send the notice. An
accepted invitation queues mail to the supplied mailbox. Delivery still depends on
the worker, SMTP, eligibility and shared mail budgets.

When a poll is scheduled, selected attendees receive ordinary booking confirmation.
Eligible non-selected voters instead receive an informational outcome without an ICS
attachment, join link or booking management link. Later booking changes use ordinary
booking messages for attendees and informational updates for eligible non-selected voters.
Hourmere sends no cancellation email for a poll that was never scheduled.
See [managing meeting polls](/docs/meeting-polls) for the host actions.

中文：投票开放期间，尚未投票的受邀者或已验证的公开报名者，每场投票每个邮箱最多收到一次提醒。只有在截止前超过 24 小时创建的投票，才会在截止前 24 小时将提醒加入待发流程。点击退订链接后须确认，退订只会停止提醒，原选票保留。到期时，系统会向仍有权限的创建者发送截止通知，附上需登录查看的结果链接。提前结束不会发送这封通知。

入选者通过普通预约邮件接收确认及后续变更。符合条件的未入选者会收到结果及后续变更通知，其中不含日历附件、参会链接或预约管理链接。取消尚未排定的投票只会更新投票状态，不会发送取消邮件。能否送达取决于后台工作进程、SMTP、收件资格及邮件限额。

## Jobs

Jobs live in Postgres, through [pg-boss](https://github.com/timgit/pg-boss) (pinned; it
needs Node 22.12+ and Postgres 13+, and runs on our Postgres 18). Self-hosting stays "app +
Postgres": no Redis, no second service to back up.

A job is declared with `defineJob`: a queue name, a zod schema for its payload, a retry
policy (limit, delay, backoff, cap), how long one attempt may run, a queue policy and a
handler. `jobs.enqueue(name, payload, options)` validates the payload (a `JobPayloadError`
names the fields, never their values) and takes:

- `startAfter`: not before this instant (reminders);
- `singletonKey`: with the `exclusive` policy, at most one queued or running job per key,
  so a second enqueue returns null;
- `transaction`: a Kysely transaction to insert the job through.

Handlers may run more than once (retries, a worker that dies mid-job), so they must be
idempotent. Payloads are stored as JSON until the job is deleted (7 days after it finishes),
so they are plain JSON and never contain secrets. A failed attempt is logged on one escaped
line with the job name, id and attempt number, never the payload.

### Enqueueing in the booking's transaction

pg-boss can run its insert through a caller-supplied connection, and ships an adapter for
Kysely transactions (`fromKysely`), which `enqueue` uses when given `transaction`. The job
then commits or rolls back with the booking, and workers cannot see it before the commit.
Tested both ways (rollback leaves no job; before the commit the job is invisible to other
connections), so no outbox table is needed. If we ever had to give this up (for example a
pooler in transaction mode), the fallback is an outbox: a `notification_outbox` row written
in the booking's transaction and a worker loop that moves rows into pg-boss.

### pg-boss's schema

pg-boss keeps its tables in its own `pgboss` schema and installs and upgrades them itself,
under its own advisory lock, so several instances may start at once. Our migration runner
only applies [`packages/db/migrations`](https://github.com/hourmere/hourmere/tree/main/packages/db/migrations) and records them in `public.schema_migrations`; it
never touches `pgboss`, `npm run db:types` excludes it, and no table of ours references it.
With `AUTO_MIGRATE=true` (the default) every role installs or upgrades the schema on start.
With `AUTO_MIGRATE=false`, `npm run db:migrate` runs our migrations and then pg-boss's own
`migrate` command, and the app refuses to start against an outdated `pgboss` schema.

## Process roles

One image; `HOURMERE_ROLE` decides what a process runs:

| Role | HTTP | Jobs |
|---|---|---|
| `all` (default) | API and web app | queues and runs them, plus pg-boss maintenance |
| `web` | API and web app | only queues them |
| `worker` | only `GET /api/health` | runs them, plus pg-boss maintenance |

`all` is the simplest self-hosting setup: one container. Larger deployments run `web` and
`worker` containers from the same image. Every role listens on `PORT`, so the image's one
`HEALTHCHECK` (`GET /api/health`) works for all of them; a worker is healthy when the
database answers, its workers are running and pg-boss's own pool answers, and it answers
404 to everything else. Do not publish a worker's port.

Database connections per process: the app pool (up to 10), Better Auth's pool (up to 10;
not in a worker), its organization-context lock pool (up to 2; not in a worker) and
pg-boss's pool (up to 5). A running notification job holds at most two app-pool
connections: one for reading the booking, one for the send transaction. With two
notification jobs at a time, a worker or `all` process keeps most of its app pool for
requests. Size Postgres's `max_connections` for 27 per `all` or `web` process and 15 per
worker, plus headroom.

A request that cannot get a connection from the app or Better Auth pool within
`DATABASE_CONNECTION_TIMEOUT` (default 10 seconds) is answered `503 service_unavailable`
with `Retry-After`. The lock pool serializes team and invitation changes (sending,
cancelling and accepting invitations; creating, updating, switching or leaving a team;
member removal and role changes; reading a team) two at a time per process, so it waits three times as long
(default 30 seconds): a burst of those requests that keeps both lock connections busy for
longer is answered 503 the same way. See
[Troubleshooting](/docs/troubleshooting#requests-fail-with-503-service_unavailable).

On SIGTERM a process stops accepting requests, then stops taking jobs and waits up to 20
seconds for running ones. Any still running then are failed and retried later by another
worker: the job's abort signal reaches the mailer, which stops waiting for the mail server,
so the open transaction rolls back (the email stays owed) and its connection is returned.
Then the pools close. (The SMTP exchange itself is not cut off and may still finish before
the process exits, in which case the retry sends that email a second time.) The job logs
one line saying it was stopped, not an error. Give it time to do so: `stop_grace_period: 35s` in
[`docker-compose.yml`](https://github.com/hourmere/hourmere/blob/main/docker-compose.yml), `docker stop -t 35`, or the orchestrator's equivalent; Docker's
default of 10 seconds cuts long jobs short (they are retried, so nothing is lost).

## Events and their jobs

Lifecycle notifications and the unchanged default reminder go through `booking-notification`, with payload
`{ bookingId, kind }` (queue policy `exclusive`, singleton key `<bookingId>:<kind>`).
The table below describes bookings that retain the default notification settings;
custom settings use their saved rules instead of the fixed reminder.

| Event (service) | Jobs queued in its transaction |
|---|---|
| Booking created (`createPublicBooking`, not on an idempotent replay) | `confirmed` now; `reminder` 24 hours before the start, only if that send time is more than one hour away |
| Booking rescheduled (`rescheduleManagedBooking`, `rescheduleHostBooking`) | for the **new** booking: `rescheduled` now; `reminder` as above. Nothing for the old one (see below) |
| Booking cancelled (`cancelManagedBooking`, `cancelHostBooking`, `cancelTeamAdminBooking`) | `cancelled` now |

The same services serve the booking page, the REST API and the MCP tools, so a booking an
agent makes, moves or cancels sends exactly the emails a person's would.

`enqueueBookingNotifications(jobs, trx, event, now)` does exactly this, and refuses to run
outside a transaction. The reminder offset is an absolute 24 hours, so across a daylight
saving change it appears an hour earlier or later on the recipient's clock. A default
reminder is skipped when the booking is made 25 hours or less before the start, including
exactly 25 hours; it is never sent immediately to catch up.

Other notification settings use durable `booking_scheduled_messages` and the
`scheduled-booking-email` job, keyed by booking version, category and rule ID. Booking
snapshots, messages and initial jobs commit together. Each message has at most thirteen
attempts; reminders stop at the start and follow-ups stop twenty-four hours after their
due time. Cancellation or rescheduling prevents pending predecessor messages from sending.

For each message, selected eligible hosts go first, then the invitee, then the guests,
so a guest address that is slow to answer cannot hold up the others. Lifecycle messages
and the default reminder select every class; configurable rules use their recipient flags.
Hosts are the booking's `booking_hosts` whose address is verified: accounts start verified, and one that
is not (it should not exist; see [data model](https://github.com/hourmere/hourmere/blob/main/docs/data-model.md)) is neither emailed nor named in the
invitation. Without a usable verified organizer, confirmations, reschedules, reminders and
follow-ups send nothing. Cancellations can still reach the invitee and guests;
conference-failure notices go to the original invitee without a guest fallback.
A removed team host receives no host notice;
cancellation uses the saved organizer for its calendar attachment, or sends text only when
that historical snapshot is unavailable. Guests are
addresses an anonymous booker typed (up to 10 per booking); invitee/guest emails share
per-recipient and instance-wide [abuse limits](#email-abuse-controls). Times are shown in the recipient's zone with its IANA display name
(spaces instead of underscores) and the GMT offset for the meeting date: the attendee's
zone from `booking_attendees`, a host's from their profile, else their default schedule,
else UTC. Host emails also show the invitee's local time when the saved invitee zone
differs from the host email's zone. Host booking notices add the invitee's contact details,
guests and answers; follow-ups omit answers. Invitee confirmations, reschedules, reminders
and conference-failure notices carry manage links; follow-ups create no new management capability.
Invitee/guest confirmations and reschedules carry an invitation (`METHOD:REQUEST`),
cancellations a cancellation (`METHOD:CANCEL`); reminders and follow-ups carry none. New host notifications
carry the same calendar item only when there is no pinned provider calendar copy (details
below). Legacy host notifications retain their invitations and cancellations.

### Email language

Booking emails use the shared [locale registry](/docs/interface-languages#development),
currently English, Simplified Chinese, German, French, Spanish and Brazilian Portuguese, throughout the subject,
plain text, HTML and user-facing calendar SUMMARY/DESCRIPTION. Each missing translated message falls back to
English independently; the selected locale still controls date/time formatting. The HTML `lang` matches the email language.
The invitee's language comes from `booking_attendees.locale`, captured from the booking
page's interface language at the first valid submission; changing the interface while
retrying that submission keeps the original request and its language. REST/MCP callers can
provide the same invitee locale. Guests follow the invitee's booking language. Each host
uses their current profile locale independently. Supported English, Simplified Chinese,
German, French, Spanish and Brazilian Portuguese BCP 47 tags map to registered language codes (`en`, `zh-CN`, `de`, `fr`, `es` and `pt-BR` today); missing, invalid or
unsupported languages fall back to English. Reschedules retain the booking's saved language.
Team invitation emails use an explicit language choice, then an instance default, then English.

French regional preferences including `fr-CA`, `fr-BE` and `fr-CH` map to `fr`.
Spanish regional preferences including `es-ES`, `es-MX`, `es-419`, `es-AR`, `es-CO` and
`es-US` map to `es` and use `es-ES` date and time formatting without changing the recipient
time zone.
Brazilian Portuguese preferences `pt-BR`, bare `pt` and other Latin-script variants such as
`pt-AO` map to `pt-BR` and use Brazilian date and 24-hour time formatting. European Portuguese
(`pt-PT`) is unsupported and falls through to the next supported language choice, then English;
it never silently receives Brazilian text. The recipient time zone stays unchanged.
German, French, Spanish and Brazilian Portuguese translations are AI-assisted (machine-translated), have not yet
been reviewed by a native speaker, and corrections are welcome.

Dates and times use that email language and the recipient time zone described above;
language selection never changes the meeting instant or calendar UID/SEQUENCE. Titles,
names, question labels, free-text answers, cancellation reasons and location values remain
the original user content. Generated answer labels such as Yes/No are localized for the host.

### Checked when sent, not when queued

The job reads the booking when it runs and sends only what is still true:

| Kind | Sent only if |
|---|---|
| `confirmed` | the booking is confirmed and has not started |
| `rescheduled` | the booking is confirmed, has not started, and replaced an earlier booking that is cancelled |
| `reminder` | the booking is confirmed and has not started |
| `follow_up` | the booking is confirmed, has not been replaced, and its scheduled end plus the configured offset has passed; the send window closes exactly 24 hours after that due time |
| `cancelled` | the booking is cancelled and no booking replaced it |

The status and start are read again inside each recipient's send transaction (without a
lock, which would hold up a cancel), so a booking cancelled while the first emails go out
gets no further confirmations; the cancellation email follows. The job also stops between
recipients once the worker is shutting down.

So nothing has to be un-queued. A reschedule cancels the old booking and creates a new one,
so the old booking's reminder finds it cancelled and sends nothing, and the new booking has
its own reminder; a cancelled booking's reminder does the same. A reschedule also does not
send a cancellation for the old booking (it has a successor): the reschedule email covers
it. This is more robust than deleting jobs by key, which would have to happen in the same
transaction and would miss any path that changes a booking without knowing about jobs.

### Sent once, with a narrow duplicate window

`booking_notifications` has one row per email: primary key (booking, kind, message key, recipient), the
recipient being `host:<user id>` or `attendee:<attendee id>` (so someone who books their own
event type gets both emails). The message key is the stable rule ID for configurable
messages and empty for lifecycle/default messages, so separate offsets remain independent.
For each recipient the job, in one transaction, inserts the row (`ON CONFLICT DO NOTHING`);
if it already exists the email has a terminal sent,
rejected or suppressed outcome and is skipped; otherwise it checks the abuse limits,
sends the email if permitted, and commits.

- A failed send rolls the row back, and the retry sends to the recipients still missing.
- Two attempts at the same time (a job that ran past its expiry and was retried while still
  running): the second insert waits for the first transaction, then skips.
- The duplicate window: the mail server accepted the email and the commit then failed (lost
  connection, crash, shutdown mid-send). The retry sends it again. If it is an invitee
  email, the first copy's manage link does not work, since its hash was rolled back; the
  second copy's does.
- A connection the database drops while the transaction waits for the mail server (restart,
  failover, `idle_in_transaction_session_timeout`) only fails that attempt: every pool
  listens for errors on its checked-out clients (`guardPoolErrors`), so the process lives.

Refusals by the mail server (`MailRejectedError`, which carries the reply codes but never the
reply text, which repeats the address):

- **About this address**: at `RCPT TO` with a mailbox or domain status (x.1.x, x.2.x), or
  without an enhanced code a 450, 550, 551, 552 or 553. The others are still attempted.
  - **Permanent** (5.1.x no such mailbox or domain, 5.2.1 mailbox disabled, or bare 550,
    551, 553): kept with `outcome = 'rejected'` (no token hash), logged on one line
    (booking id, kind, role and id, the codes, no address) and never retried.
  - **Temporary** (4xx, or a full mailbox 5.2.2 / 552): the job fails at the end, naming
    those recipients by role and id, so the retry sends only to them.
  - If every recipient would be refused for good, the job fails and retries instead: that
    says more about the mail server than about the addresses.
- **Anything else** (relaying or policy 5.7.x, sending limits 5.4.x / 5.5.x, a refusal at
  `DATA`, the server unreachable, sign-in refused, shutdown) would hit every remaining
  recipient alike, so it ends the attempt at once and the job is retried.
- Since the reschedule creates a new booking, booking id + kind already identifies an event;
  no sequence number is needed in the key.
- The row's foreign key to the booking is `DEFERRABLE INITIALLY DEFERRED`: an immediate check
  would hold a key-share lock on the booking for as long as the mail server takes, and block
  an invitee's cancel (which locks the booking `FOR UPDATE`) behind it. A test covers this.

The job also has a singleton key, so enqueueing the same event twice while one is pending
creates no second job; the table is what makes sending idempotent.

Retries: 12, from one minute doubling to an hour, about seven hours in all. After that the
job fails and stays visible in `pgboss.job` for a week.

## The manage-token problem

The invitee's reschedule/cancel secret exists in raw form only inside
`createPublicBooking` and `rescheduleManagedBooking` (`newManageToken` in `insertBooking`),
which return it once, in the HTTP response; only its SHA-256 is stored
(`bookings.manage_token_hash`). The email, however, is sent later, by a job, possibly from
another process. Options:

1. **Put the token in the job payload, encrypted** with a key derived from
   `BETTER_AUTH_SECRET` (HKDF, AES-256-GCM). Links stay the same as the API's. But the
   ciphertext sits in `pgboss.job` until the job is deleted, for a reminder weeks, and
   rotating the secret breaks every queued email (no links, or a failed job).
2. **Send the invitee's confirmation synchronously after the commit** and queue only
   retries. The request waits for the mail server, an email is lost if the process dies
   between commit and send, and a retry job needs the token anyway, so option 1 comes back.
   Reminders would still have no token.
3. **A fresh token per email, by rotating `bookings.manage_token_hash`** when the job sends.
   Nothing raw is stored, but each email invalidates the previous link: the token the API
   returned (agents keep it to manage the booking later) stops working when the
   confirmation goes out, and the confirmation's link stops working when the reminder goes
   out. That breaks the API's contract.

**Decision: option 3 without the rotation.** Each invitee email mints its own token when it
is sent and stores its SHA-256 in that email's `booking_notifications` row, in the same
transaction (so a failed send leaves no token behind). Email delivery never rotates the
booking's own hash. Host moves transfer that hash to the successor without revealing a
token. Every token, the API's and each email's, opens the booking for as long as it
exists. No raw secret is stored anywhere, encrypted or not, and the queue holds only
`{ bookingId, kind }`; management-token validity does not depend on `BETTER_AUTH_SECRET`
(the separate abuse counters do); retries are harmless (at worst an unused hash);
reminders carry working links. The cost is a second place to look
up a token (below), and several valid secrets per booking, each 256 random bits.

### Which booking a token opens

`getManagedBooking`, `cancelManagedBooking` and `rescheduleManagedBooking` (REST
`/api/v1/bookings/manage…` with `X-Manage-Token`, and the MCP tools that take a
`manageToken`) look a token up by its SHA-256 in one statement that probes both
`bookings.manage_token_hash` and `booking_notifications.manage_token_hash` (each unique, so
each probe is one index lookup) whatever the token is. So every unknown token costs the same
(two probes that find nothing), whichever table it might have been looked for in, and all
unknown, malformed or missing tokens get the same 404 `booking_not_found`. Only rows of
emails that went out match (`outcome = 'sent'`); an email the mail server refused for good
keeps no hash (a check constraint), so the secret it would have carried never opens
anything. Showing and acting resolve the booking through the same function, so they
always agree on which booking a token means.

- **After an invitee move, the API's token stays with its booking.** It shows the old, cancelled
  booking, and cancelling or rescheduling with it gets 409 `booking_cancelled`. That is the
  documented contract agents rely on: a reschedule retried after a lost response cannot move
  the meeting twice. The reschedule's response carries the new booking's token.
- **A host move preserves the invitee's API token.** `rescheduleHostBooking` returns
  `manageToken: null`, clears the old booking's hash and sets it on the successor in the
  same transaction. The host receives no invitee capability, and existing invitee links
  continue to work before the reschedule email arrives. Repeated host moves carry the
  same hash; an invitee move still has the retry behavior above.
- **An email's token stands for the meeting.** After the booking it was sent about is
  rescheduled, it follows the chain (`rescheduled_from_id`) to the booking that replaced it,
  the latest one, and shows, cancels or reschedules that one. The chain needs no hop limit:
  the link is set once, at insert, to a booking that already exists, so it cannot loop, and
  a reschedule locks and cancels what it replaces, so it cannot branch (a `CYCLE` clause
  still keeps hand-edited data from looping the query). Why follow it at all: the
  email is what the invitee keeps; the reschedule email with a fresh link may come hours
  later (retries), or not at all (refused address), and the reschedule may have been made by
  an agent that kept the new token for itself. The person who holds an email about the old
  booking is the invitee of the new one (a reschedule copies invitee and guests unchanged),
  so the link keeps the authority it had. The cost: a reschedule through an email's link is
  not retry-safe (a second submission moves the meeting again, to the same time if repeated
  as is), so the web app must not resubmit it on its own.
- **After a cancellation** every token still shows the booking, read-only (status
  `cancelled`); cancelling again or rescheduling gets 409 `booking_cancelled`.
- **Locking.** Cancel and reschedule lock the booking they act on (`FOR UPDATE`). For an
  email's token, a reschedule that committed while the request waited for that lock has
  moved the meeting on, so the chain is followed again from the locked row until the locked
  row is the latest (none can replace it while the lock is held), and only that locked row
  is checked and changed. Each further round means yet another reschedule committed while
  the request waited; after ten the request gets 409 `booking_changed` (try again) instead
  of chasing the meeting. An API token whose hash moved while waiting on a host move is
  resolved again under the same bound; after an invitee move it finds its booking cancelled.

Links put the secret in the URL fragment,
`https://<app>/booking#token=<token>&action=reschedule` (or `action=cancel`), which browsers
send neither to the server nor in `Referer`, so it stays out of logs; the web app reads it
and calls the API with `X-Manage-Token`. `action` is a hint for which form to open.
Calendar invitations never contain the secret: calendars are shared and synced. Without
`SMTP_URL` the log mailer prints emails, manage links included, as it prints sign-in links:
the same rule applies (only where whoever reads the log may act as anyone).

## Calendar invitations

`buildIcs` writes RFC 5545 with CRLF line endings, lines folded at 75 octets (never inside
a UTF-8 sequence), TEXT values escaped (`\\`, `\;`, `\,`, `\n`), control characters
removed and names quoted. The UID is `<first booking of the reschedule chain>@hourmere`
(fixed, so a change of PUBLIC_URL does not orphan calendar entries made before; calendar
write-sync must use the same iCalUID for the events it creates), so a reschedule updates the
same calendar entry; `SEQUENCE` is the number of reschedules in the chain, plus one for
cancellation. Times are UTC, including across daylight-saving changes. REQUEST adds/moves
an event; CANCEL retains the identity and sets `STATUS:CANCELLED`.

### Identity and recipients

Migration0038 marks every existing booking as protocol v1; new booking roots default to v2.
The **root's** version and organizer snapshot govern the entire reschedule chain, even when
a successor has the new default. Stop all old web/all/worker processes before migration,
including processes on other hosts, then restart every role with the new code. Migration
0038 does not support rolling deployment; mixed-version workers cannot pin the same policy.

| Recipient | New root (v2, SMTP configured) | Legacy root (v1) |
|---|---|---|
| Invitee and guests | REQUEST/CANCEL; invitee/guests are `NEEDS-ACTION;RSVP=FALSE`; a collective booking lists no host | REQUEST/CANCEL with original `ACCEPTED;RSVP=FALSE` policy; a collective booking lists no host besides the pinned ORGANIZER |
| Host without a pinned provider copy | Same REQUEST/CANCEL; primary host is `CHAIR;PARTSTAT=ACCEPTED`, other hosts accepted required participants | Original host notification REQUEST/CANCEL |
| Host with a pinned provider copy | Ordinary email; provider writeback updates/removes its calendar item | Keep REQUEST/CANCEL to update an existing emailed copy |
| Reminder, follow-up or conference failure | Ordinary email, no calendar part | Ordinary email, no calendar part |

By default, new invitations use the single mailbox from `MAIL_FROM` as ORGANIZER, with the verified
primary host's name as CN. Hosts also appear as attendees; duplicate addresses are collapsed,
including when the booker is a host or the sending mailbox is the host's own address.
Host account addresses of a **collective** booking (an event type that requires several hosts,
or a booking with several required hosts) are private to the hosts. The invitee's and guests'
copies list only the invitee and guests as attendees. Every host is named in SUMMARY and
DESCRIPTION without an address. A legacy (v1)
collective root keeps its pinned ORGANIZER, which may be a host address the invitee already
received, but lists no other host; an unpinned v1 collective root pins `MAIL_FROM`. Hosts' own
copies still list every host. Hosts are omitted rather than listed under a non-`mailto:`
address, which Gmail, Outlook and Apple Calendar do not handle consistently, and an ORGANIZER
that is not an attendee is ordinary iTIP. UID, SEQUENCE and ORGANIZER are unchanged, so an
update or cancellation of a booking made before this rule replaces the existing calendar
entry. Mail sent before the change cannot be recalled. A collective booking stays collective
after hosts leave or lose verification, so a remaining host's address is not revealed.
Invitee/guest summaries name every required host of a collective booking; host summaries name
the invitee. Every recipient gets a neutral DESCRIPTION naming all required hosts and Hourmere.
Single-host and round-robin bookings continue to name their one assigned host. REQUEST descriptions also explain that
accepting or declining the calendar invitation does not cancel the booking, in the recipient's
language. Invitees are directed to the confirmation email's cancellation link, hosts to open
the booking in Hourmere, and guests to contact the person who booked or the host. That
explanation contains no URL or secret.
Calendar data excludes booking answers, private management links and management tokens.

Avoid a Gmail or Google Workspace address, or any other address registered as a Google
account, for `MAIL_FROM`: Gmail may treat that address as a Google organizer (unconfirmed).
Use a separate mailbox that can receive mail, because calendar RSVP replies go to ORGANIZER;
a no-reply address that rejects incoming mail bounces those replies.

The worker atomically pins the organizer email/name on the root before SMTP. Retries,
reschedules and cancellations reuse it after host/profile or `MAIL_FROM` changes. Keep the
sending mailbox stable: if it changes, the old ORGANIZER remains and `SENT-BY` names the
current sender, but some clients (including Outlook) ignore that delegation parameter.
For legacy roots, migration captures the stored conference organizer when available, else
the first surviving verified host/member and its display-name fallback. Historical identity
changes/deletions that happened before this snapshot cannot be reconstructed. The old
organizer is retained rather than silently transferring an existing UID to a new mailbox.
When the calendar-reply test feature is enabled, invitations for eligible new bookings use a
dedicated reply organizer. The email sender remains `MAIL_FROM` and appears as `SENT-BY` in the
calendar data. Old bookings, series and group bookings keep their existing organizer rules.
Disabling the feature stops assigning new reply organizers. Existing reply organizers carry
through reschedules and cancellations. See [calendar reply settings](/docs/configuration#email-and-registration).

Without SMTP, the log mailer retains the legacy host-based preview and does not invent an
instance mailbox; it sends no real calendar invitation.

A pinned provider copy means a `booking_calendar_targets` destination, an automatic Meet
organizer destination, or a conference mirror with an actual calendar destination. A
`not_configured`/destination-less mirror still gets its email invitation. Pending or failed
configured copies continue through provider reconciliation/retry; their emails do not add a
second item. We do not use PUBLISH: it is a static publication with no ATTENDEE and cannot
replace the REQUEST/CANCEL scheduling lifecycle.

### Email headers, MIME and replies

From always remains the authenticated, operator-configured `MAIL_FROM`; Hourmere does not
impersonate a host's mailbox. No redundant Sender header is added. Ordinary email Reply-To
is the booker for host mail. Single-host and round-robin invitee and guest mail replies to
the one assigned host; that host's address (also the calendar attendee) is the only host
address it contains. Collective invitee and guest mail carries no host address at all and no
Reply-To, so replies go to `MAIL_FROM`. This covers confirmations, reschedules,
cancellations, default and configured reminders, follow-ups, conference-failure notices and
reschedule requests, which add one sentence saying that replies are not delivered to the
hosts; where the email carries the invitee's management links, it points to them for
rescheduling or cancelling. The configured From and pinned calendar ORGANIZER do not change.
This does not route calendar status replies: iTIP clients send those to ORGANIZER, even with
SENT-BY.
Invalid Reply-To addresses are omitted individually without blocking notification delivery.

**Known limitation:** invitees and guests of a collective booking cannot reply to any host.
Replies to these emails go to the `MAIL_FROM` mailbox, which an operator may not read; the
hosts see the invitee's address in their own notices and can write to the invitee directly.
Invitees reschedule or cancel with the management links in their confirmation, reminder and
reschedule emails; cancellations and follow-ups carry no new management link, and guests
never receive one. The same rule applies to bookings made before this change: their later
emails omit host addresses, except the pinned ORGANIZER of a legacy (v1) booking.

Collective booking emails use a locale-aware list of host names in the subject, introduction
and Host field. Subjects with more than three hosts show the first three names and a localized
remaining count; the body and calendar title/description retain the full list. Host emails
also show the other required hosts by name, without adding their contact addresses. Host
links contain only the booking ID. If it is outside the current space, the server first
checks current membership and booking-host or team owner/admin access. Only an authorized
reader switches to that space, with the expected current space checked and the new session
confirmed. Other readers see the same not-found page without a switch. Team administrators
receive only the team-administration detail fields; a link grants no host authority.

`NEEDS-ACTION` leaves adding/accepting the invitation to the recipient's calendar. The
booking itself is already confirmed in Hourmere. `RSVP=FALSE` deliberately does not solicit
REPLY messages, but it does **not** stop Gmail from offering Yes/No/Maybe or sending calendar
replies to the pinned ORGANIZER (normally `MAIL_FROM` for new roots). Legacy roots may still send
replies directly to their original host organizer. Ordinary email Reply-To does not change
that routing. Declining in a calendar never cancels a booking.
Use Cancel booking on the private management page or the original email's cancellation link.
The public confirmation and management pages explain this distinction.

Processing calendar replies is off by default and unavailable in the Cloud profile.
On a [configured self-hosted instance](/docs/self-hosting#stage-a-cloudflare-email-worker),
current hosts can open the booking detail to see each attendee's answer and receipt time
on an eligible invitation. If the attendee has no recorded reply, the page says so. A first decline
or a change of answer can also trigger a private host email. Replies record intent only.
They do not mark attendance, change reminders or update connected calendars.

日历回复处理默认关闭，Cloud 部署不支持开启。在配置好的自托管实例上，当前主持人可在符合条件的
预约详情中查看每位参与者的回复。首次拒绝或更改答复时，主持人可能收到单独的邮件通知。
回复仅表明出席意向，不记录实际出席情况，也不会更改提醒或已连接的日历。拒绝邀请不会取消预约。

Every email carrying a REQUEST explains the limitation in the recipient's language and
role. The invitee's hint sits next to Cancel / Reschedule near the top of the body; hosts
are directed to cancel in Hourmere, and guests are directed to contact the booker or host.
Guests never receive the invitee's management link or token. Suppressed invitations
(including hosts with provider copies and invitees using the same address), cancellations,
reminders, follow-ups and conference-failure notices have no calendar-response hint. Reminders carry no
ICS; their invitee management links still work.

SMTP uses Nodemailer's `icalEvent`: a `text/calendar; method=REQUEST` (or CANCEL) alternative
with UTF-8 plus an identical downloadable `application/ics` attachment (`invite.ics` or
`cancel.ics`). Text and HTML remain in the message, including the invitee's management links.
Some clients display only the meeting card and hide those bodies; the neutral DESCRIPTION
provides context, while management still requires opening the original email body. This
MIME shape follows [Nodemailer's calendar guidance](https://nodemailer.com/message/calendar-events)
and [Cal.com's Outlook compatibility fix](https://github.com/calcom/cal.com/commit/7adab1f65fab6c53b036beae2cd2a7479780ba55).

This policy follows [RFC5545](https://www.rfc-editor.org/rfc/rfc5545.html),
[RFC5546](https://www.rfc-editor.org/rfc/rfc5546.html#section-3.2.2) and
[RFC6047](https://www.rfc-editor.org/rfc/rfc6047.html#section-2.4).
It improves identity alignment and calendar MIME recognition; it does not guarantee Inbox
placement, response buttons or automatic addition. Gmail's known-sender/invitation settings
still apply.
Real Gmail external-invitee and Outlook.com checks, including update/cancel, are required.

### Operator runbook for calendar replies

Keep `MAIL_FROM` able to receive mail and assign someone to monitor it. Archive its calendar
replies, identify the booking and contact its actual host manually, including for declines.
Replies to this mailbox do not trigger host notices. Do not treat an incoming
calendar reply as authorization to cancel: cancellation remains an explicit Hourmere action.

An instance with **one fixed host** may use its mail provider's filter to forward calendar
replies to that host:

1. Verify the fixed host's forwarding destination with the mail provider.
2. Inspect representative calendar replies and select conditions supported by that provider.
   Subject prefixes and language vary; a subject filter alone cannot reliably identify every
   calendar reply or only declines. If the mailbox also receives support or other private
   mail, forward only reliably classified replies; otherwise sort them manually.
3. Forward a copy and retain the original in the monitored mailbox. Whole-mailbox forwarding
   is appropriate only for a dedicated invitation mailbox or when its sole host is also
   authorized to receive all other mail there.
4. Test accept, tentative and decline replies, plus a reply after rescheduling. Verify that
   the host receives each original reply, the mailbox retains its copy, and the Hourmere
   booking stays confirmed until someone explicitly cancels it. Check the rule and delivery
   failures regularly.

For example, in [Zoho Mail's filter-based forwarding settings](https://www.zoho.com/mail/help/email-forwarding.html),
open **Settings → Filters → New Filter**, set the tested conditions and select **Forward to**
with the verified host address. Save the filter and keep the original message. For dedicated
whole-mailbox forwarding, open **Settings → Mail Accounts → Forwards** and leave
**Delete original email copy after forwarding** unchecked; this setting belongs to the
whole-mailbox forwarding page.
Monitor forwarding health; Zoho can disable forwarding after repeated delivery failures.

This is a fixed single-host workaround. Shared multi-host instances need the booking's UID
mapped to its actual host(s); ordinary mailbox rules have no access to that mapping. Names,
subjects and sender addresses cannot route replies reliably, and forwarding every reply to
all hosts exposes other bookings. Forwarding also does not update calendar attendance or
make the host the organizer. Multi-host operators should use monitored manual handling.

## How the booking services queue them

The booking services load everything their decision needs inside their transactions; the
job loads the rest when it runs (event type title, question labels, host names, emails and
zones, the reschedule chain), which it must do anyway to check the booking's current state.
So the services pass only ids:

- `PublicContext` and `ServiceContext` carry an optional `notify` (`BookingNotifier` in
  `@hourmere/scheduling`): `(trx, event, now) => Promise<void>`, called with the
  transaction that makes the change and the instant the service used for its checks (read
  after it waited for its locks), which also decides whether a reminder is queued.
  Scheduling stays free of pg-boss and mail; tests pass a fake.
  The session-only `cancelTeamAdminBooking` service requires this dependency explicitly;
  it refuses a missing notifier before changing the booking.
- `createPublicBooking` calls it after `insertBooking`, inside the transaction, so never on
  the replay paths (a replay found before or after the host lock returns before it, and
  a concurrent duplicate's unique violation rolls back its jobs with it):
  `{ type: 'created', bookingId, start }`.
- `rescheduleManagedBooking` and `rescheduleHostBooking`, after `insertBooking`: `{ type: 'rescheduled', bookingId:
  <new booking>, start }`. The old booking gets no job of its own: its queued confirmation
  and reminder find it cancelled when they run, and a `cancelled` job would find it
  replaced and send nothing either.
- `cancelLocked` (shared by `cancelManagedBooking` and `cancelHostBooking`), after the
  update: `{ type: 'cancelled', bookingId }`.
- [`server.ts`](https://github.com/hourmere/hourmere/blob/main/apps/server/src/server.ts) builds `notify = bookingNotifier(jobs)` (`@hourmere/notifications`, which
  calls `enqueueBookingNotifications`) for the `all` and `web` roles and passes it to
  `publicRoutes`, `bookingRoutes`, `teamBookingRoutes` and the MCP `bookingTools`, which put it in the contexts
  they build. A worker serves no bookings and needs none.

If `notify` throws (the queue insert fails), the booking change fails with it: a booking
never commits without its emails, and a job never exists for a booking that did not commit.
Tests cover both directions, replays, REST and MCP, and the token rules above:
[`packages/scheduling/src/bookings.test.ts`](https://github.com/hourmere/hourmere/blob/main/packages/scheduling/src/bookings.test.ts) (the services, with a fake notifier),
[`apps/server/src/booking-notifications.test.ts`](https://github.com/hourmere/hourmere/blob/main/apps/server/src/booking-notifications.test.ts) (REST and MCP with real jobs, the job
handler run in-process and a capturing mailer) and [`apps/server/src/server.test.ts`](https://github.com/hourmere/hourmere/blob/main/apps/server/src/server.test.ts) (the
composition root, with the log mailer and a running worker).

Hosts can edit their display name in **Personal settings**. Notifications read the current name when
sent; an empty legacy name falls back to the profile handle, then the verified email
address. Email subjects use that current label; calendar organizer CN stays pinned once first sent.

## Sign-in links

Login delivery uses separate `sign-in-email` jobs. Every request takes the same enqueue
path; a worker decides account/registration eligibility. Job JSON carries only an outbox
ID, and the expiring outbox encrypts the recipient and scanner-safe fragment URL. See
[data-model.md](https://github.com/hourmere/hourmere/blob/main/docs/data-model.md#sign-in-email-outbox) for storage and cleanup. Web-only
processes need a worker for sign-in mail, just as they do for booking notifications.
Sign-in emails use the requester's interface-language cookie (`hourmere-language`), then
the request's `Accept-Language`, then English. That choice is stored inside the encrypted
outbox payload so a worker and its retries use the same language; older queued payloads
without a language remain English. Workers ignore unknown additive outbox fields and
fall back to English for unsupported languages while still validating the recipient and
sign-in URL. Restart web and worker processes together when upgrading: older workers
strictly reject the new `language` field and discard the email. Direct delivery uses the
same selection. Subjects, plain text, HTML and HTML `lang` are localized together.

## Guest email controls

Guests are additional recipients supplied by an invitee. New bookings can add them only
when the host enables **Allow invitees to add guests** on that event type; the default is
off, including for event types created before migration 0015. REST and MCP expose the
`allowGuests` flag on event-type detail and authenticated discovery. Nonempty guests on
a disabled event type return `400 guests_not_allowed` before any booking, attendee or
notification is stored. Enabled types retain the ten-guest cap and existing rate limits.

Turning the setting off affects new bookings. Existing guests remain eligible for reminders and follow-ups
and calendar updates/cancellations, subject to the email limits below; retries of a
successfully committed booking preserve the original result.

## Mail suppressed after a bounce or complaint

Instances with [Zoho CPaaS email feedback](/docs/self-hosting#zoho-cpaas-email-feedback)
enabled suppress delivery after a hard bounce, a complaint, or three distinct soft
bounces in seven days. Booking notification receipts record a suppressed outcome and
reason. You can still request an email sign-in link or SSO mailbox proof message, subject
to the usual rate limits. Signing in with an email link or completing SSO mailbox proof
clears suppression for that address. If the email does not arrive, use another configured
sign-in method or contact the instance operator. Operators can clear suppression after
resolving the delivery issue.

## Email abuse controls

App invitation creation and explicit resends are limited at admission:
`INVITATION_INVITER_MAX_PER_HOUR` (default 20) and `INVITATION_INVITER_MAX_PER_DAY`
(default 100), shared across an inviter's teams; `INVITATION_TEAM_MAX_PER_HOUR` (default
50) and `INVITATION_TEAM_MAX_PER_DAY` (default 200), shared across a team's inviters.
App invitations count app requests for an address across teams and SCIM requests from
their own team against `MAIL_RECIPIENT_MAX_PER_HOUR` and `MAIL_RECIPIENT_MAX_PER_DAY`.
SCIM admissions use the
same settings to count an address's invitations within the organization and have a separate
team budget. `INVITATION_GLOBAL_RECIPIENT_MULTIPLIER` (default four) multiplies each
configured recipient limit to cap invitations for that address across the instance.
[SCIM provisioning](/docs/scim#invitations-and-initial-sync)
describes these limits for initial syncs. Invitations use their own recipient HMAC domain
and share the global mail-budget lock. `MAIL_MAX_PER_HOUR` is debited at send time.
Ordinary request retries and exact
resend replays do not spend another slot; explicit resends never reset rolling counts.
Deleting invitations or teams cannot reset those counts. Request counts expire from the
two-day accounting ledger and do not indicate SMTP delivery. Admission stores only a
purpose-separated recipient HMAC, the team identifier, the request time and the inviter
identifier for app invitations.

Explicit resends require the invitation ID, expected generation and UUID request ID;
they wait 60 seconds from the later of the generation start and latest delivery update,
including worker attempts, stop at 32 generations and extend expiry by the original validity
length. The invitation sender updates `updated_at` on every delivery attempt
so this post-delivery cooldown holds. Each delivery generation retains its existing
maximum of four SMTP attempts.
Expired or business-terminal invitations need a new invitation. The expired-row action
atomically cancels the expired invitation and creates a new ID with the acting administrator
as inviter, under the usual new-invitation limits. The invite form cancels expired rows for
that address in the creation transaction too. Old links stay unusable and signup trust
follows the new inviter. Invitation admission
never invokes the sign-in worker's account/sign-up eligibility decision and does not
grant an inviter any new registration authority. Errors use fixed codes and diagnostics
omit recipients and underlying database/provider text.

If the original inviter leaves or is removed from the team, their pending invitations are
no longer valid. Neither resend nor the expired-row replacement action can reuse them:
both refuse with `INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION`.
Acceptance uses the same error code.
Native recipient invitation discovery omits these rows. They grant no signup exception:
an otherwise ineligible address receives no sign-in email and cannot create an account.
A current owner/admin must cancel any old pending invitation and send a fresh invitation
in their own name through the invite form.
The administrator list shows **No longer valid**, with derived `invalidReason: "inviter_left"`;
cancellation remains allowed. Demotion while the inviter remains a member leaves validity
unchanged. These checks do not rewrite the invitation's stored lifecycle.

Invitation admission commits the invitation and queued delivery intent together, then
waits for durable pg-boss enqueueing before returning success. It never waits for SMTP.
If enqueueing fails or cannot confirm the exclusive job, the request returns HTTP 503
`INVITATION_DELIVERY_UNAVAILABLE`; the invitation and queued intent remain saved. Retry
the same request, including the same resend request ID and expected generation, to
recover without creating another generation or spending another admission slot.

The `invitation-email-v1` queue carries only `{ invitationId, generation }`, with an
exclusive `invitation-email:v1:<invitationId>:<generation>` key and zero pg-boss retries.
The delivery record owns the eventual attempt budget. A worker-startup and every-minute
repairer checks at most 100 due records per pass, advances its invitation-ID
cursor even after an individual failure, and repairs missing live jobs transactionally.
It checks the pinned pg-boss job identity, payload, state and expiry before enqueueing.
Terminal delivery records are never automatically requeued.

The repairer rechecks lifecycle and generation before enqueueing: canceled, accepted,
rejected, unknown-status or expired invitations become `skipped`; stale candidates leave
the newer generation untouched. If a waiting job reaches its 24-hour retention expiry,
or a running job's expiry passes, repair cancels only the matching expired job inside the
replacement transaction. This preserves job history and releases the exclusive key even
before pg-boss maintenance runs. Live jobs and completed, canceled or failed history stay
intact. A delivery-row lock and the exclusive index serialize replacement attempts;
later passes reuse the current live replacement. Completed history is never a live job.
A previously queued job may remain after its delivery generation is skipped or superseded;
the sender rereads the current row, generation, invitation status and expiry before every
attempt. It reads the recipient address and organization from the current invitation,
never from the queued job. The sender must recheck authorization before SMTP.
Shared non-reserved mail capacity is checked and debited at
send time, once for the authorized attempt, independently of admission accounting.

Invitees may reschedule a booking at most `BOOKING_MAX_INVITEE_RESCHEDULES` times (default
5) across its entire reschedule chain. New response tokens and older email links use the
same count; host/admin moves neither consume nor reset it. `0` disables invitee
rescheduling. At the cap, invitee slot lookup and rescheduling return HTTP 409
`booking_reschedule_limit`, with an English/Chinese manage-page message asking them to
contact the host. Cancelling remains possible, and authenticated hosts may still move it.
Existing chains count their earlier invitee moves too.

Before every booking notification send (confirmed, rescheduled, cancelled, reminder,
follow-up and conference-failure notices), the worker enforces two rolling windows for invitees and
guests: `MAIL_RECIPIENT_MAX_PER_HOUR` (default 5) and `MAIL_RECIPIENT_MAX_PER_DAY` (default
20, over 24 hours). These counters are shared across bookings and organizations. Host mail
does not consume the booking recipient budget. Changing IPs, cancelling and rebooking, or
deleting a booking does not reset the mail counters.

After checking account/registration policy, the sign-in worker applies
`SIGN_IN_MAIL_MAX_PER_HOUR` (default 5) and `SIGN_IN_MAIL_MAX_PER_DAY` (default 20, over
24 hours). Sign-in recipient hashes use a separate domain from booking hashes, so sign-in
and booking recipient counts do not mix, even for the same mailbox. If limited, the worker
deletes the outbox row, emits a WARN with the recipient hash and reason only, and sends
nothing. Retrying that job never resends it. Every sign-in request retains the same HTTP
response whether an address is ineligible, under a mail limit or allowed to receive mail;
the HTTP request does not check these budgets or wait for SMTP.

Recipient normalization is trim + lowercase only. Plus-addressing, Gmail dots and IDN
variants are not merged; the instance cap is the backstop for those variants. Ledger and
suppression-log recipient hashes use HMAC-SHA-256 with a key derived from
`BETTER_AUTH_SECRET` under a fixed mail-accounting label, and separate booking/sign-in/invitation
domains. Without the secret, hashes cannot be matched against a dictionary of addresses.
Use the same secret on every web and worker process. Rotating it resets the recipient
counters because earlier hashes no longer match, while instance counts remain intact.

`MAIL_MAX_PER_HOUR` (default 100, `0` means unlimited) counts **booking notification and
sign-in sends, plus team invitation attempt reservations**, including hosts, across every
worker sharing this instance's database. Invitee, guest and team invitation messages are
suppressed once that many were counted in the
preceding hour. Hosts are sent first within each booking job. Host and sign-in mail may
continue until 120% of that cap (rounded down), then are suppressed too; both share that
reserve, and sign-in recipient limits still apply. For example, with the default cap,
invitee/guest/team invitation mail stops at 100 and host/sign-in mail stops at 120. Set the
cap below
your SMTP provider's hourly allowance, accounting for this reserve and any other mail
using the same provider. For a cap below 5, rounding may leave no extra allowance.

Cap checks use one shared database advisory lock across workers. Booking notification
and sign-in sends retain that lock and their transaction through SMTP, so slow SMTP holds
up other booking notification and sign-in sends until it finishes or fails.
Successful sends add only a recipient hash for invitee/guest and sign-in mail (NULL for
host mail) and a timestamp to `notification_email_sends`; no plain address is stored in
this ledger. Failed sends roll back their count and remain retryable under the existing
policy. Team invitation workers instead commit their shared-capacity reservation with
the attempt and lease before SMTP, then release the lock. That reservation remains
counted on failure, crash or a subsequent cancellation check; admission never debits it.
Invitation recipient request limits are accounted separately at admission. The SMTP
acceptance/failed-commit duplicate window described above still applies.

A limited booking message commits `booking_notifications.outcome = 'suppressed'`, a stable
`suppression_reason`, and no manage-token hash. It does not fail the booking or the job,
and retries never send it later, even when the rolling window clears or an operator raises
the cap. A structured WARN log includes booking/kind, reason and recipient hash, never the
plain email address. Operators can count outcomes and reasons in `booking_notifications`;
these receipts remain subject to existing booking deletion. A sign-in email dropped by
the rate limit has its outbox row deleted.

The hourly `notification-email-cleanup` job purges ledger rows older than two days,
independently of booking deletion. Migration 0040's unchanged backfill seeds the ledger
from all retained sent receipts for the last two days. Rows without recipient identity get
a NULL hash and still count toward the instance cap. Its legacy unkeyed SHA-256 hashes (and
any rows from earlier code) count toward the instance cap but do not match new HMAC
recipient windows. The recipient-count gap
lasts at most 24 hours, and those old hashes are purged after two days. Deleted identities
cannot be recovered. Mixed old/new processes are schema-compatible, but old workers send
without being counted or enforcing these budgets: build first, stop all old web/all/worker
processes, then start the new code. See the
[0040 upgrade notes](/docs/self-hosting#upgrading-from-a-pre-10-checkout).

These controls have no CAPTCHA, do not verify invitee/guest addresses, and apply per
instance/database. Per-IP request limits remain in process memory; separate instances do
not share a mail budget. The controls reduce volume and may suppress legitimate updates;
invitees who reach a limit should contact the host.

An attacker who can trigger mail to eligible addresses can exhaust the instance hourly cap,
including its host/sign-in reserve. Until the rolling hour clears (up to an hour after the
last counted send, longer if triggering continues), every host's sign-in email is dropped,
so hosts must request a new link later, and all booking notification mail is suppressed and
never sent later. Existing sessions are unaffected. Operators can raise `MAIL_MAX_PER_HOUR`
while keeping the cap, reserve and other mail within their provider's limit; raising it does
not resend messages that were already suppressed.

## Team invitation delivery design notes

Team invitations keep their current delivery generation in `invitation_deliveries`,
separate from the invitation's acceptance and expiry state. The delivery record contains
the generation, bounded attempt count, due time, claim lease, job and resend request IDs,
safe outcome/error code, SMTP acceptance time, creation/update times and nullable
`last_attempt_at`. Migration 0045 adds nullable `authorized_by_user_id`: new generations
record the acting administrator, whose current name appears as “invited by” and whose team
authority is checked before sending. Legacy null rows use the original inviter. Deleting
a recorded actor does not erase the UUID or fall back to the original inviter: sending
stops instead. The original invitation inviter remains the signup-policy identity and must
independently remain a member of the invitation's team, even if another administrator
authorized the latest delivery generation.
An SMTP acceptance does not mean that the recipient received, read or
accepted the invitation. Pending, unexpired invitations retain their delivery tombstones,
so resends cannot reset the generation cap or original validity duration. Expired pending,
accepted, canceled and rejected invitations become eligible for seven-day delivery cleanup;
expired IDs are never renewed. See the [storage contract](https://github.com/hourmere/hourmere/blob/main/docs/data-model.md#invitation-delivery-storage)
and the [administrator summary](/docs/api-conventions#team-invitation-delivery-summaries).

The session-only administrator summary includes the invited email address for verified
owners/admins of that team, so they can identify their own team's invitations. Members,
other teams and API-key/OAuth callers cannot read it. The summary exposes no invitation
links or tokens, mail bodies, credentials or raw provider errors. Delivery storage,
diagnostics and job payloads keep their separate recipient-privacy rules.

Each generation has at most four SMTP attempts. Before contacting the mail server, the
worker commits an incremented attempt count, an updated `updated_at`, a shared-capacity
debit and a random 120-second lease. Two workers racing the same generation wait for
the delivery-row lock and then check the committed state, so a live claim prevents a
second send. SMTP waits at most 60 seconds, bounded by the remaining lease minus a
one-second safety margin. Less than one second of usable time prevents a new send;
template rendering and the pre-send transaction's completion consume that budget too.
The job expires after 180 seconds.
The capacity reservation remains consumed if a crash or cancellation follows the claim
but prevents its network call; admission never consumes this shared sending budget.
Transient failures retain the same generation and persist 60, 120 and 240-second backoffs.
The every-minute repairer can add up to one repair cycle to that delay, plus queue
scheduling time before a worker actually starts the retry.
The application and repairer own this budget, with zero pg-boss retries. A crash after
the attempt commit consumes that attempt. An expired final claim becomes `failed`;
it never receives a fifth attempt. Permanent refusal, configuration errors, rate limits
and exhaustion also retain a fixed safe failure code in the administrator's summary.

The sender rechecks invitation eligibility before each attempt: accepted, canceled,
rejected, expired or unknown-status invitations stop, and stale jobs cannot send or
change a successor generation. An already recorded `smtp_accepted` generation is also
terminal. Both the claim and pre-SMTP transactions use the shared team-management and
invitation eligibility policy: the current generation's authorizing administrator must
still be a current owner/admin of the non-personal team, the original inviter must still
belong to that team (any role), the invitation role must be allowed, and the recipient must not
already belong to the team. Otherwise the generation becomes terminal
`skipped/invitation_ineligible` without SMTP or automatic retries. Template rendering
failure is terminal `failed/transport_error`, distinct from `smtp_not_configured`.
Its SMTP acceptance timestamp means only **accepted by the mail server**. It does not promise
inbox placement, reading or team membership. SMTP acceptance followed by a failed database
commit leaves a duplicate window: a later attempt within the remaining budget may send
a duplicate. A timeout or shutdown abort only stops waiting for the mail transport;
an exchange already under way may still be accepted in the background and overlap a
later retry. The shorter deadline prevents the worker from intentionally waiting past
its lease, but cannot recall submitted mail. Leases do not provide exactly-once SMTP
delivery. Cancellation or authorization changes can still race an SMTP call after its
final database check.

Mail bodies, usable invitation links, tokens and raw provider/database errors never enter
job logs. Invitation mail uses the sensitive transport path; diagnostics contain safe IDs,
attempts, states and fixed error codes, with recipient addresses omitted or redacted.
An unconfigured SMTP transport is a failure rather than SMTP acceptance.

Migration 0044 makes `last_attempt_at` exclusively owned by the
`invitation_delivery_attempt_time` database trigger. The invitation sender does
not write this column; it records an attempt by incrementing `attempts`. The trigger
overwrites any explicit INSERT or UPDATE value. Inserts with positive attempts,
increased attempts and a changed generation with positive attempts receive the database's
`clock_timestamp()`. Zero attempts clear the timestamp, including a new generation's
reset; all other updates preserve the prior value. Outcome and metadata changes cannot
fabricate an attempt time. Legacy rows remain null because their historical attempt
times are unknown, even if their counters are positive. Senders must still update
`updated_at` for the resend cooldown; it is separate from this attempt timestamp.

## Outbound booking webhooks

The composition root also invokes the optional webhook notifier in the same booking
transaction. Its ID-only jobs and immutable minimal snapshots are independent of email
delivery and management capabilities. Global configuration defaults off; see
[Booking webhooks](/docs/webhooks) for signatures, retry limits, permissions and network policy.

For explicitly automatic Google Meet bookings, confirmed/rescheduled invitations and reminders wait for current-revision readiness through a durable outbox. Old generic jobs gate again before each send. Terminal failures generate a separately labelled `conference_failed` notice to host/booker without REQUEST ICS; cancellation messages remain independent. Sensitive meeting messages are omitted from the development log mailer. See [Automatic Google Meet](/docs/automatic-google-meet).

For [recurring bookings](/docs/recurring-bookings) with automatic conferences, the series
confirmation and any calendar attachment can go out while some links are still pending. The
confirmation becomes due under the [series conference timing rules](/docs/recurring-bookings#automatic-conferences)
within 30 minutes of commit. Dispatch polling and mail delivery can add time. The email
and included calendar entries mark pending members “Meeting link pending” and failed
members “No automatic meeting link”. A member still on its original booking has no
separate “Meeting link needs attention”
(`conference_failed`) notice. Host confirmation copies name failed dates and include repair
instructions. Members' reminders still wait for a ready link and carry it if the reminder
remains due. Cancellation mail proceeds independently of conference readiness. Moving a
member separately makes the replacement an ordinary booking, with an invitation held until
the link is ready and at most one failure notice.

### Conference outbox delivery budget

Migration0024 gives each conference outbox row one initial attempt and at most twelve
retries. Its persisted delay starts at one minute, doubles and caps at one hour. A new cron
job never resets that budget. Temporary recipient refusal, all-recipient permanent refusal,
transport errors and interrupted attempts consume the same row budget; a broken booking
does not prevent another booking from being attempted. Already committed recipient receipts
remain deduplicated. Missing original booker or a temporarily unverified organizer does not
fabricate a delivered invitation; a restored eligible identity can release the pending
notice when it is next due. REQUEST/reminder notices still stop when the meeting starts.
A terminal conference failure may have a finite logistical retry after start.

For series mail, a link or failure that changes after the confirmation is reported only
under the [link-update rule](/docs/recurring-bookings#link-update-rule) and only before
that member starts. Link-update mail reports failures to the booker and hosts. Guests get
no failure notices or failure reports in link updates. Check the series manage page or host
series detail for the current state. Hosts can also check their own booking pages and see
ready links in their provider calendar copies where available. Link updates use the same
13-attempt retry budget. Waiting for an earlier summary to finish, for the 60-minute spacing
or for the rolling-day cap to clear consumes no attempt.

Each attempt commits a random ten-minute lease and increments its counter before SMTP,
without holding a booking/outbox row lock during network I/O. Sends receive a four-minute
attempt deadline and the worker's shutdown signal. Lease ownership is checked again before
each new recipient, and completion uses the lease ID and attempt number. A stale worker
cannot consume the replacement worker's claim. A crashed final attempt becomes exhausted
after its lease expires; no fourteenth attempt is authorized. Each dispatch handles at most
100 obsolete notices, 100 expired final claims and 100 distinct outbox delivery attempts; the same row is not
immediately retried again within that dispatch. SMTP acceptance followed by a failed
receipt commit still has the previously documented duplicate window; leases do not make
external SMTP delivery exactly once.

Migration0026 adds `skipped_at`, a distinct terminal outcome with `delivered=false`:
the booking was cancelled, replaced or already started, a failure notice was overtaken by
conference recovery, or its invitation/failure gate
closed while an attempt was delivering. Already committed recipient receipts remain visible;
skipped never claims that every intended recipient was emailed. A lifecycle sweep skips
unclaimed obsolete rows without consuming an attempt and never takes a live lease. A notice
waiting for its ready/failed conference state remains unclaimed while that gate is closed;
it may become eligible later. A notice skipped during delivery remains terminal.

`exhausted_at` is an inspectable terminal failure, with `delivered=false` and a bounded
`last_error` classification. Diagnostics contain booking ID/kind, never SMTP response text,
recipient addresses, answers, meeting URLs or tokens:

```sql
SELECT booking_id,kind,attempts,due_at,last_error,exhausted_at,skipped_at,
       CASE WHEN delivered THEN 'delivered'
            WHEN skipped_at IS NOT NULL THEN 'skipped'
            WHEN exhausted_at IS NOT NULL THEN 'exhausted'
            ELSE 'pending' END AS outcome
  FROM booking_conference_notifications
 WHERE NOT delivered
 ORDER BY due_at;
```

Repair mail configuration or identity first. An operator may deliberately grant one
identified exhausted row a new budget during maintenance after workers have stopped and
the previous lease has ended; do not automatically reset every failed row. Existing
recipient receipts and current booking/revision/verification guards must remain intact.
Skipped rows need no delivery repair; current cancellations and reschedules have their own
notifications. This is not a force-send endpoint or a promise of real inbox acceptance.

Old rows retain their exact `due_at` and `delivered` values on upgrade, and `skipped_at`
starts null without rewriting historical delivery outcomes. Because earlier
attempt history was not recorded, their new counter starts at zero: one finite post-upgrade
budget, without inventing historical sends or erasing existing recipient receipts.

## Waitlist delivery

Verified waitlist entries receive a best-effort broadcast when ordinary cached availability
finds a matching opening. Each message has at most three exact suggestions. Everyone eligible
enters the same cohort; there is no hold or priority. Shared mail limits, delivery failures
and earlier bookings can result in partial delivery. Suppressed slots are never back-filled.
Verification and availability messages use the ordinary booking-recipient budget and the
instance cap, without the host/sign-in reserve. SMTP (`SMTP_URL` and `MAIL_FROM`) must be configured; private waitlist
messages and capabilities are never printed by the development mailer.

The worker scans durable outboxes at startup and every minute in bounded batches; queue
payloads contain no recipient or capability. The outboxes own three durable attempts with
60/120-second backoff and a two-minute recovery lease. Notification deadlines are the earliest
of discovery plus 24 elapsed hours, entry expiry, and the first suggested start minus the
current notice requirement. The worker waits for SMTP for at most 60 seconds, shortened to
the remaining lease and message lifetime.
A claim commits before SMTP; restart repair consumes it rather than resetting attempts.
The shared mail lock serializes the final lifecycle, exact availability and budget checks
through SMTP acceptance and the receipt/ledger commit. No event, host, booking or waitlist
entry row lock spans SMTP. Accepted receipts prevent subsequent sends; slot tombstones
survive terminal outcomes, removal and re-enrollment.

SMTP acceptance is not inbox delivery. Acceptance followed by a failed receipt commit may
cause a duplicate. A timed-out or shutdown-aborted exchange may still finish in the background
and overlap a later retry. Removal or booking after the final check can also race a send
already starting. These are bounded external-delivery windows, not an exactly-once promise.

Verification/removal links open a no-store, no-referrer confirmation page; only an explicit
same-origin POST changes state. Booking suggestions put the management token and notification
preview deadline in the URL path, never a query. Their responses keep no-referrer/no-store,
and server diagnostics redact raw and encoded capabilities. After the preview deadline,
the ordinary picker remains available, including optional waitlist attribution; editing a
presentation deadline grants no booking permission and never changes the entry deadline.
The ordinary booking transaction decides the winner. Losing a race refreshes remaining
available times and keeps the original waiting deadline. Self-removal revokes outstanding
capabilities and stops unsent work; opening a link alone does not remove or book anything.

Operators using their own proxy or CDN must also redact waitlist capability path segments
in access and error logs, including upstream failures and encoded paths. Apply the same rule
to one-time booking tokens under `/book/`, `/embed/book/` and `/api/v1/book/`, as well as
secret query strings and headers. The bundled Caddy configuration omits the complete URI;
see [proxy behavior](/docs/self-hosting#proxy-behavior-and-an-existing-proxy).

Public joining, host administration, REST/MCP/CLI operations, mail-link confirmations and
optional public-booking attribution are available. See [booking waitlists](/docs/booking-waitlist)
for setup, SMTP requirements, capacity errors and the complete lifecycle.

## SMS reminders

An optional [operator-configured Twilio provider](/docs/sms-provider) sends booking
reminders to invitees who supply a mobile number and explicitly consent. Hosts enable
SMS per event type. Existing per-number, instance and organization limits apply; charges
belong to the operator's Twilio account. Signed inbound STOP messages suppress that
number across the instance under the same transaction fence as send reservations, and
START/UNSTOP re-enables it. SMS jobs and failures are separate from booking and email
delivery. See the SMS guide for inbound webhook setup, replay protection and limitations.

## Meeting-poll credential mail

`meeting-poll-email-v1` scans durable invitation, verification and recovery intents every
minute in `worker` and `all` roles. Messages use the voter's saved language and time zone,
with complete English, Simplified Chinese, German, French, Spanish and Brazilian Portuguese
copy. They never look up account membership or include other voters, ballots, booking
management links, conference links or calendar files. Links carry credentials only in
fragments and open the voter and reminder opt-out pages. Opening a link itself neither
verifies an address nor votes.

Each transaction checks the meeting-poll key fence before locks or ciphertext access.
Internal workers use `BETTER_AUTH_SECRET` for the poll key. Claims lock the poll before
its delivery row; SMTP runs outside transactions. A committed claim has a five-minute
lease, consumes an attempt and reserves the shared notification instance/hour and
recipient/hour/day budget atomically. Defaults remain 100 instance messages/hour and
5 recipient messages/hour, 20/day; configured limits apply. These reservations share
booking-mail recipient accounting. Failed, interrupted and uncertain sends conservatively
consume budget, so concurrent workers cannot exceed a last available slot. The shared
mail budgets apply in addition to request limits and the poll’s per-mailbox recovery
and resend limits. See [self-hosting and poll limits](/docs/self-hosting#meeting-poll-credentials-and-recovery).

Temporary failures retry after 1, 2, 4 and 8 minutes, with at most five attempts including
crashed claims. Permanent failures and missing SMTP configuration stop delivery. Terminal
sent, suppressed or skipped rows erase their ciphertext. Recovery repeats the current
credential unchanged; it sends nothing after public pending expiry or the poll deadline.
Only recovery can send after early closure. Cancellation, scheduling, withdrawal, removal,
event deletion and superseded credentials suppress unsent work. Voting mail also includes
an independent reminder opt-out capability, stable across recovery and resend.

A state change after the final eligibility check can race an in-flight SMTP send; the
credential's service checks still enforce current authority. SMTP acceptance followed by
a failed receipt commit can cause a duplicate when the lease expires. This is the existing
mail acceptance/receipt window, bounded by attempts and budgets, not an exactly-once claim.
No raw provider/database error or capability is logged; without SMTP, sensitive poll mail
is skipped rather than sent to the development log mailer.

`meeting-poll-capability-expiry-v1` clears expired capability ciphertext hourly in batches
of at most 500, skipping locked polls and capabilities. It retains digest-only credentials
for permitted read-only history. Poll/voter deletion and the existing cleanup cascades
remove their dependent private data.

中文：工作进程每分钟检查待发的邀请、验证和找回邮件。邮件使用投票人保存的语言和时区，链接凭证放在 `#` 后。投票邮件与普通预约邮件共用每实例、每收件人的发送限额，重发和找回另有冷却时间及次数上限。找回只重发当前有效凭证，不延长有效期。未配置 SMTP 时会跳过发送，开发日志不会输出可用链接。后台任务每小时清除到期的凭证密文，并保留用于获准只读查看历史记录的凭证摘要。
