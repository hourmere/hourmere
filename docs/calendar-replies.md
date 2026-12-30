# Calendar replies by email

Hourmere sends calendar invitations. Processing email replies is off by default.
The [Cloud profile](cloud-deployment.md#cloud-startup-checks) rejects enabling either
reply flag. Self-hosters can enable processing in production once the receiving path is
ready and tested. It applies only to eligible new invitations.

| Client | Result with real accounts, December 2026 |
| --- | --- |
| Gmail (web) | Accept, decline and tentative responses were recorded. |
| Apple Calendar and Mail on macOS | Replies arrived without the attendee and response fields. Hourmere ignored them, and hosts see that no response was recorded. |
| Outlook | Not tested. |

Declining in a calendar leaves the Hourmere booking confirmed. Invitees
cancel or reschedule through the private Hourmere management page or the email's management
links. Existing operator guidance remains applicable.
[Notifications](../apps/site/src/content/docs/docs/notifications.md#calendar-invitations) ·
[Troubleshooting](../apps/site/src/content/docs/docs/troubleshooting.md) ·
[Operator runbook](../apps/site/src/content/docs/docs/self-hosting.md#handle-calendar-replies)

## Scope

**c1 records RSVP intent.** For an eligible invitation sent by Hourmere, a domain-authenticated
iTIP REPLY claiming the matching invited mailbox can set the booker's or a guest's response
to Accepted, Declined or Tentative for that invitation revision. An authorized current host
can see the status and may receive a private, localized notice. No usable reply means No
response recorded. An RSVP is distinct from actual attendance and from the existing
host-marked no-show field.

**c1 must never** confirm, cancel, reinstate or reschedule a booking, move or release a slot,
add or remove an attendee, change a no-show marker, act on a payment or refund, or change
availability, reminders, booking lifecycle notifications, workflows, webhooks, conferences
or provider calendar copies. It must never send a scheduling message or auto-reply in
response to inbound mail, forward that mail, or expose a management credential. Each reply
can target only the unique issued attendee matched by the checks below. A decline leaves
the active booking and all its normal obligations in place.

**c2 is a separate design.** It could offer an explicit, authenticated cancellation
confirmation through the existing Hourmere management flow. A calendar decline, a reply
address token, or opening a link would never be the confirmation. Eligibility, copy, actor
authentication, expiry, cancellation policy, and payment effects need their own review.
c1 has no cancellation prompt or handoff.

## Outbound identity and inbound routing

[The mail builder](../packages/mail/src/ics.ts) emits REQUEST and CANCEL as iCalendar.
[Booking notifications](../packages/notifications/src/index.ts) use
`<root booking ID>@hourmere` as UID across a reschedule chain. The REQUEST sequence is
the chain depth (zero initially). CANCEL uses depth plus one. DTSTAMP is UTC. Modern
notifications pin the organizer on the root before SMTP, normally to `MAIL_FROM`, and
keep it through retries, reschedules and cancellations. Earlier bookings may be pinned
to a host. The current mailer keeps the authenticated SMTP From and adds `SENT-BY` when
it differs from the pinned organizer. Client handling of that delegation varies.
Invitees and guests normally have `PARTSTAT=NEEDS-ACTION;RSVP=FALSE`. Clients can
still offer an RSVP and send one to the organizer. Ordinary email Reply-To has its own
routing rules and cannot direct an iTIP reply. [iMIP, RFC 6047 §§2–3](https://www.rfc-editor.org/rfc/rfc6047.html#section-2)

Fix the eligibility marker and routing token on each eligible new root in the
booking-creation transaction. On the first send, the ordinary booking mail path uses
that marker to select the reply organizer (`rsvp+<token>@CALENDAR_REPLY_DOMAIN` with the
default local part). It pins the address as the iCalendar ORGANIZER for the entire UID
lifetime through the existing compare-and-set `pinCalendarOrganizer`. The series and
group-slot pinning paths keep their existing organizer candidates. Keep ordinary SMTP
From and Reply-To behavior. The mailer adds
`SENT-BY` because `MAIL_FROM` differs from the reply organizer. DMARC alignment is
unaffected because ORGANIZER does not take part in DMARC.

The opaque routing token uses 128 random bits encoded as 26 lowercase base32 characters
without padding. The matcher accepts case-folded aliases. Adapters must sign the SMTP
RCPT TO as received, including the `+token`. Scope the lookup to the signed envelope
recipient's domain, which must equal `CALENDAR_REPLY_DOMAIN`, and to this instance.
Bind the token to one organization, root
and pinned organizer. Store a lookup digest and keep the address needed for future outbound
calendar messages protected. On eligible roots the staged organizer is stored in
`bookings.notification_snapshot.calendarReplyOrganizer` as a sealed `crsv1::` value.
Before SMTP, the worker atomically pins that value in `bookings.ical_organizer_email`
and removes the staging entry.
A compact signed alias is an alternative if it fits mail address limits and supports
key rotation and revocation. Keep booking IDs, emails and booking-management tokens out
of the alias. A root-wide alias lets all copies preserve the same organizer. Its holders
include invitees, guests and anyone they share the calendar with, so it cannot prove
attendee identity. Keep old domains and aliases routable through their supported booking
lifetimes. Invalidation stops reply writes without changing an issued organizer.

Invitations continue to use `RSVP=FALSE` even when processing is enabled.
`CALENDAR_REPLY_RSVP_TRUE` is reserved and does not change outgoing invitations.
Roots created before enablement or while it is off keep their pinned `MAIL_FROM`
or host organizer for life. Their replies reach that mailbox and follow the manual runbook.
There is no backfill or re-invitation. Use the issuance snapshot to distinguish recipients
accepted by outbound SMTP for an eligible REQUEST from addresses that merely appear on a
calendar copy. Route-token invitations require actual SMTP and sensitive-mail handling
that suppresses MIME debug logging. If the feature is later turned off, preserve
already-issued organizers for normal updates and CANCELs, stop soliciting and processing
replies, and keep their addresses routable for the supported lifetime. Use a receipt-time
enablement generation so queued mail from a disabled interval cannot be processed after
re-enabling.

Protected sends require the staged organizer and available SMTP. If either stays
unavailable, delivery ends after at most 13 attempts, including the initial attempt.
Diagnostics record `protected_calendar_organizer_missing` or
`protected_calendar_smtp_unavailable` without exposing the organizer or message.

| Deployment | Options | Recommendation |
| --- | --- | --- |
| All deployments | Signed raw-MIME push through the ingress contract below. | Required. |
| Hourmere Cloud | The dedicated reply-only domain is **`hourmere.app`**. Its Cloudflare zone has no existing mail service. | Use the [reference Email Worker](#reference-cloudflare-email-worker). Keep the existing Zoho MX for hourmere&#46;com unchanged. [Cloudflare Email Routing MX requirements](https://developers.cloudflare.com/email-service/reference/troubleshooting/#conflicts-with-external-mail-providers) |
| Self-hosted | Use the reference Cloudflare Worker on the operator's own domain or supply an MTA pipe or relay that implements the signed push contract below. | Preserve the SMTP envelope, exact MIME bytes and trusted authentication results. Self-hosting has no Cloudflare dependency. |

Adapters send `POST /api/inbound/calendar-replies` with `Content-Type: message/rfc822`
and the exact received bytes as the request body. The media type is case-insensitive
and may include parameters. Use the following custom headers.

| Header | Value |
| --- | --- |
| `Hourmere-Inbound-Timestamp` | Unix seconds. |
| `Hourmere-Inbound-Delivery-Id` | Unique per adapter, at most 128 ASCII characters. |
| `Hourmere-Envelope-To` | Exactly one SMTP RCPT TO. |
| `Hourmere-Envelope-From` | The SMTP MAIL FROM. May be empty. |
| `Hourmere-Inbound-Signature` | `v1=<hex>`. |

ASCII envelope addresses only (SMTPUTF8 not supported). The server rejects non-ASCII
envelope headers with `400` before computing the HMAC.

Compute HMAC-SHA256 with the adapter's `CALENDAR_REPLY_INGRESS_SECRET` over
`v1\n{timestamp}\n{deliveryId}\n{envelopeTo}\n{envelopeFrom}\n{hex sha256(body)}`,
where `\n` is a newline. Compare signatures in constant time. Accept the current secret
or `CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS`. Reject timestamps more than 300 seconds from
the current time. Remember delivery IDs per adapter for 24 hours and return the first
outcome for a replayed ID.

Enforce `CALENDAR_REPLY_MAX_BYTES` (default 1 MiB) while streaming and limit all custom
headers to 8 KiB in total. Check signature, size and recipient domain before parsing the
mail. Match the signed envelope local part case-insensitively against the configured
prefix, a literal `+` and exactly 26 characters from `[a-z2-7]`. Other valid mailboxes
on the reply domain get a terminal `ineligible` receipt without storing the envelope or
body. Return the same empty JSON object and `202` as for a durably spooled reply.
This check never looks up a booking or tests whether the token exists.

For a matching shape, count stored ciphertext bytes including the envelope, base64
encoding and encryption overhead. Count unexpired pending rows, including claims and
delayed retries. Expired rows release capacity before cleanup. If the new message
would exceed either limit, return `503` without recording its delivery ID. Existing
receipts still replay their first response at capacity. Startup requires at least
`4 * ceil(CALENDAR_REPLY_MAX_BYTES / 3) + 1024` pending bytes (1,399,128 at the default
raw limit). This covers padded base64 plus room for the envelope, JSON and encryption.

Use `401` for failed authentication, `413` for an oversize body and `400` for invalid
transport fields, including a recipient domain mismatch. Each web replica counts unverified
failures by IPv4 address or IPv6 /64. After 120 per minute, further unverified failures
receive `429` with `Retry-After`.
Set `TRUSTED_PROXIES` for proxies that supply the client IP. Each web replica allows
an IP at the limit 20 more body reads per 60-second window. After header and declared
size checks, reserve a read before consuming the stream. A valid signature immediately
refunds it, including for a verified permanent rejection. Once all reads are in use
or spent, return `429` without reading the body, even for a shared adapter IP.
The streaming size limit and separate attendee authorization still apply.
Treat `429` and `503` (including transient store failures) as temporary failures so the MTA retries (SMTP 4xx or pipe exit 75).

中文：通过传输校验后，入口按不区分大小写的方式检查收件地址前缀、加号和 26 位
`[a-z2-7]` 令牌。域内其他合法地址也返回 `202`，只记录 `ineligible`，不保存信封或正文。
`CALENDAR_REPLY_MAX_PENDING_ROWS` 默认 2000 条，`CALENDAR_REPLY_MAX_PENDING_BYTES`
默认 134217728 字节（128 MiB），两者均为正整数。按密文实际大小计入信封、Base64
和加密开销，包含处理中及等待重试的邮件。过期即释放配额，无需等到清理。启动时字节上限
至少为 `4 * ceil(CALENDAR_REPLY_MAX_BYTES / 3) + 1024`（默认原文上限下为 1,399,128 字节）。
超过任一上限返回 `503`，不占用投递 ID。已有回执仍返回首次结果。
每个 Web 副本按 IPv4 地址或 IPv6 /64 网段计数，每分钟达到 120 次未通过验证的失败后，
后续验证失败返回 `429`。每 60 秒额外提供 20 次正文读取机会，验签成功立即归还。额度用尽时，即使是共享出口
的适配器也会在读取正文前收到 `429`。收到 `429` 或 `503` 时应让邮件服务器重试。

**Optional pull adapter.** Resend's signed `email.received` event can trigger authenticated
retrieval of the original message and receiver-computed authentication results. Cap webhook
JSON at 64 KiB and retrieved raw MIME at 1 MiB. Use only authenticated provider metadata to
retrieve original data from allowlisted HTTPS endpoints with redirects disabled and a bounded
response. Public documentation describes `received_for` as derived from `Received` headers.
Use this adapter only if it can supply the authoritative SMTP envelope recipient with the
intact alias, independently of visible recipient headers, and meet the push contract.
[Resend inbound mail](https://resend.com/docs/dashboard/receiving/introduction) ·
[Webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests) ·
[Received email fields](https://resend.com/docs/api-reference/emails/retrieve-received-email)

### Reference Cloudflare Email Worker

Test the receiving path on a staging instance before setting `CALENDAR_REPLIES_ENABLED=true`
in production. For the staging run, use a dedicated test domain and controlled accounts. From the repository root, run
`cd tools/calendar-reply-email-worker` and `npm ci --ignore-scripts`. Authenticate
Wrangler to the intended Cloudflare account. Choose **one** target for the routing rule.

**Phase A sample capture.** Create a private R2 bucket named `hourmere-reply-samples`
(or change the `CAPTURE_BUCKET` binding in [wrangler.jsonc](../tools/calendar-reply-email-worker/wrangler.jsonc)).
Set an enabled object lifecycle rule on the whole bucket to delete objects after **7 days**
before collecting any mail. The Worker does not configure expiration. Generate a separate
random 32-byte key, store it as standard base64 in a secret manager and paste it at the
secret prompt. Keep keys out of command arguments, Wrangler variables and source files.

```sh
npx wrangler secret put CAPTURE_KEY --env capture
npx wrangler deploy --env capture
```

The capture environment (`MODE=capture`) uses AES-256-GCM to encrypt the raw MIME and
envelope under a random UUID object name. It never calls the app. A failed capture is
dropped, so check that each expected sample arrived. On a private workstation with
Wrangler read access, inject `CAPTURE_KEY` through the environment. Set `SAMPLE_ID` to
the object UUID from R2 and `OUTPUT_DIR` to a new absolute directory outside the checkout.

```sh
npm run download -- hourmere-reply-samples "$SAMPLE_ID" "$OUTPUT_DIR"
```

Restrict access to the decrypted `message.eml` and `envelope.json` and delete local
copies after analysis. R2 lifecycle rules cannot remove downloads. Disconnect the capture
rule when collection ends.

**Signed push.** In the default environment (`MODE=forward`), set `HOURMERE_INGRESS_URL`
under `vars` in `wrangler.jsonc` to your direct HTTPS ingress URL, for example
`https://hourmere.example.com/api/inbound/calendar-replies`. Enter the same random
secret configured on the staging server when prompted. During rotation, allow the previous
value on the server only until the new Worker secret is active and verified.

If the HTTPS URL or signing secret is missing or malformed, the forwarding Worker logs
a fixed diagnostic and throws so the sender can retry. Check both bindings promptly.
A well-formed secret that differs from the server's still results in `401` and a dropped
delivery.

```sh
npx wrangler secret put CALENDAR_REPLY_INGRESS_SECRET
npx wrangler deploy
```

**Routing.** Enable Email Routing on the dedicated zone and review its required DNS records.
Use **Send to a Worker** for a catch-all rule, or enable subaddressing and route `rsvp`
to the Worker. Select `hourmere-calendar-replies-capture` for Phase A or
`hourmere-calendar-replies` for signed push. A catch-all also sends unrelated mail to the
Worker. Only the app matches issued aliases. Confirm that `message.to` retains the full
`+token` and the receiver supplies trustworthy authentication results before enabling
processing. Check the [owner prerequisites](#owner-prerequisites) below. A disabled app
returns `404`, so forwarding to it silently drops mail.

中文：Hourmere Cloud 已选定 `hourmere.app` 专收日历回复。自托管请先在测试实例验证收信链路，
再在生产环境设置 `CALENDAR_REPLIES_ENABLED=true`。Gmail 的回复实测可以记录，Apple 日历的
回复会被忽略，Outlook 尚未测试。采样只用获批的测试域和受控账号。先为私有 R2 桶设置
7 天自动删除规则，再按上面的采样命令配置独立的 32 字节随机密钥（标准 Base64）并部署。
在本机通过环境变量传入 `CAPTURE_KEY`，按对象 UUID 下载到仓库外的新目录，分析后删除明文。
转发时使用默认环境，填写完整的 HTTPS 入口地址和与服务器一致的签名密钥。在专用域启用
Email Routing，把全收规则或支持子地址的 `rsvp` 规则指向对应 Worker。全收规则也会收取
无关邮件。确认信封地址保留 `+token` 且认证结果可信后，才可在测试实例验证转发。
入口地址或密钥缺失、格式错误时，转发 Worker 只记录固定提示并抛出临时错误，供发件方重试。
若密钥格式正确但与服务器不一致，服务器会返回 `401`，该邮件仍会被丢弃。

### Owner prerequisites

- Provision a dedicated receiving domain/subdomain with MX and an actual mailbox, MTA or
  inbound provider. Keep normal transactional and support mail on their existing routes.
  Verify address length and exact alias preservation from SMTP reception to the adapter,
  including when header To differs from envelope RCPT TO. Keep the outbound SMTP sender
  verified and check delivery with the new organizer address and `SENT-BY`.
- Provide the HTTPS endpoint, one ingress secret per adapter with rotation, and a receiver
  that prepends its own Authentication-Results under a stable authserv-id and removes
  incoming copies that claim that id.
- Approve provider/mailbox retention, deletion, access and applicable data residency
  before live mail. Configure quotas, monitoring, cleanup, and ownership of abuse,
  rotation, outages, and old-domain continuity. For Cloud, approve tenant-scoped rollout
  and a way to stop processing and retrying an affected inlet.
- Provide a staging instance, receiving domain and controlled client accounts for the
  real-client matrix below. Repository fixtures can exercise application behavior with fake
  transports. Actual delivery, original-recipient provenance, authentication evaluation,
  provider retention, and client organizer handling require owner-provisioned infrastructure.
  Until then keep the feature off and use the existing manual runbook.

### Configuration

| Setting | Purpose |
| --- | --- |
| `CALENDAR_REPLIES_ENABLED` | Defaults to off. Enables reply ingress, organizer eligibility, host display and host notices. Use the receipt-time enablement generation for processing. |
| `CALENDAR_REPLY_DOMAIN` | Dedicated reply domain. |
| `CALENDAR_REPLY_LOCAL_PART` | Reply address local part before the `+token`. Defaults to `rsvp`. The local part may use up to 37 ASCII characters, and it and the domain together may use up to 226. |
| `CALENDAR_REPLY_INGRESS_SECRET` and `CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS` | Current ingress secret and optional previous secret for rotation. Each must use 32–1024 printable ASCII characters without whitespace. The two values must differ. |
| `CALENDAR_REPLY_TRUSTED_AUTHSERV_ID` | Trusted receiving boundary's Authentication-Results authserv-id. |
| `CALENDAR_REPLY_MAX_BYTES` | Maximum raw request body in bytes. Defaults to 1048576, also the hard ceiling. |
| `CALENDAR_REPLY_MAX_PENDING_ROWS` | Maximum pending messages across the instance. Positive integer, default 2000. |
| `CALENDAR_REPLY_MAX_PENDING_BYTES` | Maximum total encrypted payload bytes across the instance. Positive integer, default 134217728 (128 MiB). |
| `CALENDAR_REPLY_RSVP_TRUE` | Defaults to `false`. Reserved for future use. |

Startup fails if the feature is enabled without SMTP, the domain, the current ingress secret
or the trusted authserv-id.

Rotating `BETTER_AUTH_SECRET` makes up to 24 hours of in-flight spool rows unreadable.
The same secret protects staged and pinned organizers for the life of each eligible
booking. Replacing it makes those existing organizer values unreadable, so the app
cannot use them for later sends, including updates and cancellations.

### Enablement and migration 0223

Use the same settings on all web and worker replicas. Every role applies its flag at
startup. An enabled restart keeps the current generation. Starting with the flag off
revokes it in the database, and enabling again creates a fresh generation. A running
ingress returns `503` while the generation is absent. After re-enabling it stamps new
mail with the current database generation and warns once if that differs from startup.
Workers with an old generation cannot claim or apply mail. Restart all roles
when changing the flag. Editing an environment file alone does not apply it.

Before upgrading, pause forwarding and drain any mail you need processed. Stop all old
workers and web replicas before starting the new version. Receipts from before
migration 0223 have no generation. Like mail from a previous generation, they become
`ineligible` when next due, without decryption, dedupe, RSVP changes or host notices. The adapter must handle
any mail it holds outside Hourmere separately.

中文：所有应用和 worker 使用相同配置，修改开关后重启全部实例。保持启用时重启沿用原代次，
以关闭配置启动会撤销当前代次，此时仍在运行的入口返回 `503`。再次开启后，入口使用数据库中的
新代次接收邮件，发现与启动时不同会告警一次。旧代次的 worker 不能领取或处理邮件。
升级前暂停转发，先处理完需要保留的邮件，停止所有旧版 worker 和 Web 副本后再启动新版本。
迁移 0223 之前没有代次的邮件与旧代次邮件一样，到期领取时标记为 `ineligible` 并清除密文，
不解密、不写入回复、不通知主持人。
适配器在系统外暂存的邮件由运营者另行处理。

### Upgrading across migration 0214

Before the rollout, pause any live forwarding and hold incoming replies at the receiving
adapter. Apply `CALENDAR_REPLIES_ENABLED=false` to every running instance before
migration 0214 runs. The migration requires `next_attempt_at` on spool rows with an
encrypted payload, and older ingress code omits it on new rows. Once every app and
worker is running the upgraded code, you can re-enable ingress and replay held mail.

中文：跨迁移 0214 滚动升级前，先暂停现有转发并在接收适配器暂存邮件，再在所有运行中的
实例上关闭 `CALENDAR_REPLIES_ENABLED`。含加密原文的暂存记录必须写入 `next_attempt_at`，
旧版入口不会写入该字段。等应用和 worker 全部升级后，可重新启用入口并投递暂存邮件。

### Host detail and notices

On an eligible confirmed booking revision, the current host can see each attendee's
accepted, declined or tentative reply and the trusted receipt time. An attendee without a reply shows
**No response recorded**. The display and notice both use the stored normalized reply.
The REST detail supplies `attendees[].calendarReply`; booking lists, public and invitee
views, MCP and the CLI omit the field. The display and host notices use `CALENDAR_REPLIES_ENABLED`.

When the inbound processing worker is available, the first decline or any subsequent
change of answer queues a private email with the state change in the same transaction.
Repeated answers that only advance the timestamp
keep the current notice eligible without creating a new one. The worker waits 60 seconds
after capture, discards superseded transitions and rechecks the current booking revision,
root eligibility and each host's access before SMTP. A quick round trip within that window
is also silent when the final status matches the last status emailed to that host or
returns to a first acceptance or tentative reply that recorded state silently.
Each eligible verified host receives
at most one logical delivery per transition. Delivery uses the instance mail budget and
suppression list, expires 24 hours after capture, and carries only the normalized answer,
the stored attendee name and the booking title. An uncertain SMTP handoff can still
produce a duplicate if retried.

### Connected host calendars

An email reply updates Hourmere's RSVP record. Google Calendar, Microsoft Calendar
and CalDAV copies continue to follow booking creation, rescheduling and cancellation.
Reply processing queues no provider writes, so the response shown on a connected
calendar may differ from the response Hourmere records.

中文：邮件回复更新 Hourmere 中的出席意向。Google、Microsoft 和 CalDAV 日历副本继续随预约
创建、改期和取消而更新。处理回复不会向连接的日历写入出席意向，因此日历上显示的状态可能
与 Hourmere 记录的状态不同。

### MIME extraction

`parseCalendarReplyMime` from `@hourmere/mail/calendar-reply-mime` takes an in-memory byte
array and the trusted authserv-id. It returns the lowercased ASCII From mailbox and domain,
the original local part for exact attendee matching, the topmost trusted
Authentication-Results verdict, and the decoded calendar bytes with their declared charset
and MIME method. A successful extraction can carry a DMARC fail or none.
The consumer must require a pass with aligned `header.from`, verified ingress, and
agreement between the MIME method and the parsed iTIP method before authorizing writes.

The reader walks mixed, alternative and related multiparts in wire order. Inline
`text/calendar` and attachments with that media type qualify for selection. A declared
REPLY takes precedence over the first other candidate. Multiple REPLY parts with
identical decoded bytes can represent the same reply. Different REPLY bytes produce
a conflict. The root and all visited parts, including opaque attachments, share the
32-entity budget. The root is at depth zero and a part may be at most four levels below
it. All calendar candidates share 64 KiB of decoded data within the 1 MiB raw message cap.
Non-ASCII calendar bytes require an explicit UTF-8 charset and valid UTF-8.

## Matching and ordering

Process mail using the following gates, with a single outcome for each delivery.
The internal `processCalendarReply` service in `@hourmere/scheduling/calendar-replies`
takes the verified envelope recipient, decrypted MIME bytes, trusted authserv-id and
first receipt time. It first checks the configured alias domain and local part and
looks up the token digest. A delivery that cannot route to an eligible root stops
before MIME parsing. The caller enforces receipt-generation enablement.

1. **Extract an unambiguous reply.** Accept a top-level or multipart `text/calendar` entity
   with MIME `method=REPLY` and VCALENDAR `METHOD:REPLY`, case-insensitive for method
   names. One VCALENDAR, one non-recurring VEVENT, one ORGANIZER, one ATTENDEE, one UID and
   one UTC DTSTAMP. Recognize only explicit ATTENDEE `PARTSTAT=ACCEPTED`, `DECLINED`
   or `TENTATIVE`. An omitted SEQUENCE means zero, which only matches an issued zero.
   Reject malformed/duplicate identity properties and parameters, negative or out-of-range
   SEQUENCE, recurrence, delegation or attendee `SENT-BY`, and unsuccessful
   `REQUEST-STATUS`. Tolerate optional client metadata within limits but discard it.
   A MIME part whose method disagrees with the calendar, ambiguous calendars, an embedded
   forwarded message, `COUNTER`, `CANCEL`, ordinary mail, and subject-only replies cannot
   set a status. Use only the standards-compliant MIME form at launch. Real-client evidence
   can justify specific additional representations after review.
   [iTIP VEVENT REPLY, RFC 5546 §3.2.3](https://www.rfc-editor.org/rfc/rfc5546.html#section-3.2.3) ·
   [MIME method binding, RFC 6047 §2.4](https://www.rfc-editor.org/rfc/rfc6047.html#section-2.4)
2. **Resolve the issued REQUEST.** Each POST carries one signed envelope recipient. An
   adapter POSTs once per RCPT, with distinct delivery IDs sharing a prefix. Evaluate each
   copy on its own. A token is bound to one root UID and organizer, so at most one copy can
   match. Header To and Cc never select a route. Compare UID exactly after iCalendar
   decoding, and compare ORGANIZER with the actual issued organizer and receiving alias.
   Match to the current confirmed leaf booking and its exact issued REQUEST sequence and
   recipient record. An old sequence is stale even with a newer DTSTAMP. A future or unissued
   sequence cannot advance the organizer's revision. Ignore replies to cancelled bookings
   and rescheduled predecessors, including after the new REQUEST is delayed. A new booking
   revision starts with no response for that revision. Never transfer a reply to a
   successor, another UID, or a different group seat. Persist the outbound snapshot
   before sending, and require a durable successful send marker. If a matching send is
   in flight or SMTP accepted it before the delivery transaction committed, retry the
   receipt within the worker budget. A permanent or unresolved send failure leaves no
   RSVP state.
3. **Match one authorized attendee.** Require exactly one From header carrying one mailbox,
   with a trusted alignment verdict for its domain on this same message. Require that
   mailbox to match both the decoded ATTENDEE `mailto:` and a unique booking-attendee row, and
   require that row and address to match the REQUEST issuance snapshot. Match either
   the booker or a guest actually sent an eligible REQUEST. Parse mailto as a URI and
   reject queries, fragments and address lists before decoding its mailbox once. Reject
   decoded control characters and require a valid single mailbox. Parse From as an email
   header without URI decoding. Compare domains case-insensitively. For the initial
   supported ASCII mailbox subset, preserve the local part exactly. Do not strip plus
   tags, dots or alias domains, derive identities from display names, or collapse two
   rows that compare equal under existing invitation deduplication. Host-only entries,
   removed attendees, unknown or ambiguous addresses and replies by a forwardee or
   delegate are ignored. An authorized original attendee's direct reply must still pass
   every check. [iMIP address and reply rules](https://www.rfc-editor.org/rfc/rfc6047.html#section-2.3)
4. **Apply atomically.** Recheck current organization, booking state, revision,
   participant, cutoff and feature eligibility in the transaction that writes the RSVP.
   Serialize against cancellation/rescheduling, using the same ownership and lock order
   as the existing booking mutation path. Within the current sequence, retain the newest
   valid reply DTSTAMP per attendee. Require DTSTAMP no earlier than the first issuance
   stamp minus five minutes and no later than the trusted inbound receipt time plus five
   minutes. Preserve first issuance and the first trusted receipt time across retries.
   An older stamp is stale. Equal stamp and equal status is a duplicate. Equal stamp
   and conflicting status leaves the existing row as received and records a safe
   conflict reason. Arrival time and the mail's Date or Message-ID never override
   ordering. A newer identical status advances the watermark without another host
   notice. Use the delivery receipt and the atomic RSVP update independently, so a
   replay with a new delivery ID or Message-ID cannot send another notice or restore
   an earlier status. [iTIP message sequencing](https://www.rfc-editor.org/rfc/rfc5546.html#section-2.1.5)

Persist the current normalized status, revision and DTSTAMP keyed to the organization,
booking and stable attendee ID. Extend the per-recipient delivery evidence in
`booking_notifications` with the bounded, tenant-scoped issuance snapshot for each eligible
recipient (pinned identity, revision, address, first issuance, SMTP acceptance marker).
Series delivery evidence stays in the existing series receipts. Reuse the same identity
and snapshot on an outbound retry. Hash the organizer mailbox with SHA-256 after lowercasing
its domain and preserving its local part. SMTP acceptance confirms handoff. Use the first trusted
receipt time to apply the late reply cutoff of 24 hours after that revision's scheduled
end. The booking and issuance checks still apply at processing time. Keep RSVP state with
the associated booking and delete it with the attendee/booking under normal data
retention. Hold receipt/dedupe metadata only for the applicable retry/replay period.
Never use a raw-mail archive as the source of attendance state.

The service returns one redacted outcome code. Routing and booking eligibility
failures return `ineligible`. Untrusted or unaligned authentication returns
`unauthenticated`. Invalid extraction or iTIP returns `invalid_mime` or
`invalid_itip`. A missing or different MIME method on an otherwise valid iTIP reply
returns `method_mismatch`. Identity checks return `uid_mismatch`,
`organizer_mismatch` or `unknown_attendee`. The state layer reports
`inactive_revision`, `future_sequence`, `unissued`, `issuance_pending`,
`outside_window`, `stale`, `duplicate`, `conflict`, `advanced` or `changed`
for the remaining checks and writes. Missing current issuance returns `unissued`
before sequence comparison. Store errors propagate to the caller for retry.

### Background processing and receipts

When enabled, the worker runs every minute. It claims one due receipt at a time,
skipping locked rows, until none are available or 45 seconds have elapsed on a
monotonic clock. It finishes an attempt already in progress. Each eligible claim reserves an
attempt before processing. A database error, lock timeout or `issuance_pending`
leaves the receipt due again after 1, 2, 4 or 8 minutes. The fifth failed attempt
records `failed` with `retry_exhausted`. An unreadable encrypted payload records
`failed` with `unreadable_payload` immediately. A worker that loses its connection
or stops mid-attempt leaves a claim another run can recover after its delay.

The worker checks the SHA-256 digests of the exact body and the lowercased signed
recipient before matching. A new delivery ID with the same bytes and recipient,
ignoring recipient case, records `duplicate`. The dedupe key, RSVP state, terminal
receipt and any host notice enqueue commit together. Each terminal receipt erases
the encrypted payload, including rejected mail and exhausted retries. A repeated
delivery ID returns the original transport response and cannot restore erased mail
during the 24-hour replay window. When processing is disabled, the hourly expiry
sweep still removes old receipts.

中文：启用后，后台每分钟运行一次，在 45 秒内逐条领取到期记录，暂时跳过锁定的记录。
队列为空时提前结束，已领取的任务可以完成。每封邮件最多尝试五次。
相同正文和签名收件地址的重投会标记为重复，比较收件地址时忽略大小写。处理进入终态后
立即删除加密原文，只保留不含地址或令牌的结果和固定失败原因。关闭处理后，每小时仍会
清理超过 24 小时的记录。

Series stay outside c1 because a series confirmation sends one summary with a multi-VEVENT
snapshot and no METHOD, so the series root members have no issued iTIP REQUEST. Link
updates keep UID and SEQUENCE. A member moved on its own uses the ordinary per-booking
REQUEST with UID `<root booking ID>@hourmere` and SEQUENCE equal to the chain depth.
The chain rule resolves a reply to that REQUEST against the current leaf, and the root's
eligibility still governs processing. Bulk cancellation adds the per-occurrence CANCEL.
Replies after CANCEL follow the cancelled-booking rule.
[Calendar attachments](recurring-bookings.md#calendar-attachments)

## Threat model

| Threat | Design control and remaining limitation |
| --- | --- |
| Spoofed sender | Trust only the topmost `Authentication-Results` field in the signed raw bytes, and only when its authserv-id equals `CALENDAR_REPLY_TRUSTED_AUTHSERV_ID`. Require `dmarc=pass` with `header.from` matching the domain of the single parsed From, case-insensitively. Ignore lower Authentication-Results fields, ARC and `Received-SPF`. If the topmost field is missing or its authserv-id differs, treat the mail as unauthenticated and ignore it. SPF can break through forwarding and DKIM can break when content is rewritten. A DMARC pass also leaves message integrity unproven, for example with SPF-only evaluation or a partial-body DKIM signature. A sender who knows the shared alias and can forge the invited From with valid domain alignment, or controls the invited mailbox, can still change that attendee's RSVP. Enable this status-only profile only with explicit owner acceptance of those risks. This profile lacks the S/MIME origin authentication specified by iMIP. [DMARC](https://www.rfc-editor.org/rfc/rfc9989.html) · [Authentication-Results trust boundary](https://www.rfc-editor.org/rfc/rfc8601.html#section-5) · [DKIM body length](https://www.rfc-editor.org/rfc/rfc6376.html#section-8.2) · [iMIP security](https://www.rfc-editor.org/rfc/rfc6047.html#section-2.2) |
| Forged or leaked routing token | Verify the ingress signature separately. Scope high-entropy aliases to the trusted recipient domain/instance and bind them to the issued UID, organization and organizer. Use a uniform response for authenticated non-matches, per-replica failure and body read limits, and shared pending row and byte limits. A leaked alias alone cannot write state. Restrict token access and redact it from diagnostics. |
| Replay and out-of-order mail | Verify the signed ingress timestamp and delivery IDs, then enforce booking state, exact issued sequence, bounded sent/received times and atomic per-attendee ordering. Duplicate transport delivery, semantic replay and a late/cancelled revision cannot emit another notice. No user-supplied Date or transport arrival time decides which status wins. |
| Oversized or malicious MIME and attachment bombs | Cap both encoded stream and decoded bytes, calendar content lines/property sizes, parts, nesting and processing time. Limit the raw request body to 1 MiB and all custom headers to 8 KiB in total. Starting parsing limits are 64 KiB total decoded calendar data, 32 parts, and MIME depth four. Enforce streaming limits with missing or dishonest lengths. Support bounded 7bit, 8bit, quoted-printable and base64. Decode transfer encoding before unfolding calendar lines and require valid UTF-8 with a UTF-8 charset parameter for non-ASCII content. Never expand archives/TNEF, decompress attachments, recurse into attached mail, fetch in-message URLs, or render HTML. Ignore binary attachments within the overall budget. Verify ceilings against real samples before launch. |
| Injection or roster disclosure | Only normalized enum, persisted attendee identity and safe timestamps reach the host-facing surface. Apply existing escaping to stored display names. Discard mail subjects, free text, URL, HTML, attachment names, calendar `COMMENT`, `DESCRIPTION`, `ATTACH`, `VALARM` and arbitrary parameters. Recheck current host access for display and any notice; no exposure in public, invitee-management or cross-space views. |
| Loops, bounces and auto-replies | Ignore DSNs, autoresponder/list traffic and unrecognized mail before applying state. Neither the app nor any adapter replies or bounces. Adapters accept and drop unmatched, oversize or invalid mail. Never call `setReject()` or return SMTP 5xx for these deliveries. Temp-fail when the app returns 5xx or `429`, is unreachable, or the forwarding Worker lacks a valid HTTPS URL or signing secret. The Worker throws (SMTP 4xx) or the pipe exits 75, so the sending MTA retries. An MTA retry gets a new delivery ID, so dedupe by SHA-256 of the body plus the envelope recipient. Queue at most one logical notice per committed status transition, separately from booking lifecycle mail. Any host email goes only to a currently authorized host and carries no calendar attachment. Recheck authorization, revision and current transition before dispatch. A newer same-status watermark leaves the transition current. An SMTP handoff already in flight cannot be recalled and an uncertain handoff can still deliver twice if retried. |
| Raw mail privacy | Push leaves no provider pointer. The ingress stores encrypted raw mail and delivery receipts with a 24-hour expiration. The hourly notification cleanup hard-deletes expired spool rows in bounded batches, including when ingress is disabled. Terminal outcomes erase raw bytes immediately. The forwarding Worker keeps no mailbox copy. Phase A retains encrypted samples separately in private R2 with a seven-day lifecycle rule. State Cloudflare's mail processing in the privacy disclosure. Keep redacted outcome codes, counters and opaque correlation IDs for at most 30 days. No bodies, subjects, addresses, raw headers, alias tokens or signed download URLs in general logs, job payloads, failure reports or host messages. Align mailbox/provider retention, backup behavior, operator access and privacy disclosures before enabling. |

## Sample corpus and real-client collection

Collect actual responses from the following surfaces, recording both client and mailbox
provider. The same application can emit different mail when bound to a different account.

| Client | Required coverage |
| --- | --- |
| Gmail | Web, Android and iOS with a controlled Gmail account; include Workspace if it is a supported Cloud target. |
| Outlook | Web, desktop (classic and new on Windows; macOS where supported) and mobile (Android and iOS), with the mailbox backend recorded (Outlook.com or Exchange Online). |
| Apple | Calendar on macOS and iOS and the invitation actions exposed by Apple Mail, with iCloud and any alternate account backend recorded separately. |
| Thunderbird | Desktop with calendar integration and a controlled mail account; record OS and version. |
| Fastmail | Web calendar and its supported invitation actions; record browser/app, account type and whether a separate calendar client performed the action. |

For each surface, send an actual Hourmere-shaped REQUEST with the proposed SMTP From,
tokened ORGANIZER, `SENT-BY` and `RSVP=TRUE`. Compare against today's `RSVP=FALSE`.
Collect Accept, Decline and Tentative (or record if unavailable), a changed response,
an explicit no-send path where offered, and an action after reschedule. On Gmail,
Outlook and Apple also exercise a guest action, forward/delegate behavior where supported,
delayed and duplicate delivery, cancellation, and a host with an existing provider copy.
Record delivery or no delivery, SMTP recipient, receiver authentication, MIME type/encoding,
calendar fields, sequence, organizer and From/attendee relationship, plus client version,
locale, and expected state. Check that the same UID updates and cancels the existing client
event and that the booking stays confirmed until an explicit Hourmere action. Document
unsupported forms and their behavior; any compatibility extension needs an authorization
and privacy review.

Use only owner-approved controlled accounts, staging DNS and invented invitees, events,
titles and links. Capture bytes at the receiving boundary before forwarding or re-saving.
Keep raw captures briefly in private, access-controlled storage with sidecar envelope and
authentication decisions. For repository fixtures, replace addresses, IDs, tokens, names,
text, calendar URLs and other identifying values, remove network traces and signature
material, and retain only wire traits needed to reproduce behavior. Redaction invalidates
signatures, so simulate trusted transport verdicts independently in tests. Review each
sanitized fixture for secrets and personal data before committing and delete raw captures
on the approved retention schedule.

[The synthetic RFC 5546/6047 fixture corpus](../packages/mail/src/fixtures/calendar-replies/README.md)
under `packages/mail` documents its fake invitation, transport assumptions and expected
results. These samples exercise the proposed profile offline. Real-client acceptance
remains a separate release gate.

## One-day implementation cards

Each card can land behind the disabled feature or exercise the shared service using fakes.
Wire the end-to-end path only when all authorization, compatibility and operator prerequisites
are met.

| Card | Deliverable | Acceptance tests |
| --- | --- | --- |
| Inbound endpoint and auth | Signed raw-MIME push with bounded body and headers, signature verification and rotation, timestamp, delivery ID and recipient domain validation. Use the same receipt/envelope contract for all adapters. | With fake signed requests, valid input durably records one receipt, including on delivery-ID replay. Wrong domain, tampered body, old timestamp and unsigned input never queue a job. Spoofed To and authentication headers cannot replace receiver metadata. Return a retryable failure on a transient durable-store error. |
| MIME extraction and limits | Stream bounded MIME and decode supported calendar parts. Discard everything outside the reply representation. | Read single-part, multipart, quoted-printable and base64 fixtures. Reject disagreeing methods, multiple candidates, nested attached mail, malformed encodings, unsupported charsets and limits at each boundary. Confirm the reader stops on a streaming overrun and never fetches a calendar URL or expands an archive. |
| iTIP REPLY parser | Parse the supported single-event iTIP profile into typed fields. | Accept all three statuses and sequence zero with an omitted SEQUENCE. Validate correctly folded UTF-8 and valid mailto encoding. Reject non-REPLY, duplicate or missing identity fields, invalid timestamps, invalid PARTSTAT, delegation and recurrence. Discard all free text, HTML and optional fields. |
| UID, organizer and attendee matching | Match issued REQUESTs and current booking-attendee rows using trusted recipient and sender evidence. | Booker and distinct issued guest can each update only their own row. Reject a valid alias paired with the wrong UID or organizer, a cross-tenant UID, an unissued or ambiguous guest, a host alias, a forwardee, an unaligned From, and any forged trust header. |
| RSVP persistence and migration | Extend `booking_notifications` with tenant-scoped issuance evidence. Store current RSVP state by stable attendee identity, separate from no-show. Reserve a new migration number and ship expectation and constraint coverage. | Upgrade populated predecessor data, verify preserved bookings and no-show rows, fresh install and no-op rerun. Enforce scoped FKs, permitted statuses and uniqueness; prove deletion cleanup and no writes to booking lifecycle fields. |
| Idempotency and out-of-order handling | Transactional current-revision recheck, ordering watermark and unique transition notice event. | Double delivery, changed Message-ID, delayed older same-sequence response, equal-stamp conflict, later same-status response, future DTSTAMP and old/future sequences converge as specified. Race a reply against cancellation and rescheduling. The successor never inherits the response and a superseded revision cannot start a notice dispatch. |
| Worker, retry and failure log | Durable leased receipt processing with finite backoff, per-inlet limits and redacted outcomes. | Inject spool and database failures, restart after claim and after commit, and verify recovery without duplicate state/notice. A reply racing SMTP acceptance followed by commit failure waits for durable acceptance or expires without a write. Permanent invalid mail stops retrying. Exhausted retries leave a safe reason only. Raw spools expire on schedule. |
| Host notification and display | Show localized RSVP intent in the authorized booking view, with optional host notice from committed status transitions. | Current eligible hosts see only their booking's status in en and zh-CN. Absent reply has neutral wording. Public, invitee, non-host and wrong-space readers see no RSVP fields. Reverse the notice job order and revoke access or supersede a revision before dispatch to prove stale notices are suppressed. No raw mail appears in the UI or notice. |
| Calendar write-back interplay | Keep Google, Microsoft and CalDAV host copies, conference mirrors and provider responses on their existing paths. Protect host-copy suppression and collective host-address privacy. | With fake providers, a reply causes zero calendar, conference, reminder, payment or booking lifecycle jobs. Existing normal REQUEST/CANCEL and write-back tests still pass, including a host with a provider copy and a collective invite with hidden host addresses. |
| Feature flag and old bookings | Start off by default and gate issuance and processing. Start rollout with newly created roots using the ordinary individual booking mail path (single-host, round-robin or collective). Exclude imports, group seats, series and departure handoffs initially. Preserve established organizers and UIDs. | Off by default preserves today's emails and blocks RSVP writes. Enable only where the inbound route is ready. Eligible new roots pin once across retries, reschedule and cancellation. No backfill, organizer replacement or unsolicited re-invitation. Disabling preserves pinned organizers, stops solicitation and writes, and prevents disabled-interval deliveries from applying after re-enabling. |
| Abuse tests | Exercise sender, token, payload, retry, loop and privacy controls using fake receivers and bounded payloads. | Forged push requests, a valid alias with an unaligned spoofed From, and aligned same-domain mail with a different local part cannot set another user's response. Test malicious/oversize inputs, spooled-text deletion, limits, forged headers, auto-replies and repeated invalid mail. Ignored mail cannot mutate bookings or disclose lookup results through responses or logs. |
| Real-client acceptance | Qualify Gmail, Outlook and Apple against the staging receive path first. Capture remaining clients for compatibility coverage. | Run the client matrix and document actual accept/decline/tentative routing, sender evidence, booking revision, guest isolation, host visibility and unchanged booking state. Verify update/cancel with the pinned organizer. Keep unvalidated or unsupported deployments off, with their ordinary manual handling documented. |

## Decisions to confirm before rollout

- Approve the strict alignment and exact-address policy with its expected compatibility
  losses, and the residual same-domain risk for status-only writes.
- For the Cloud Worker, confirm in staging that `message.to`
  keeps `+token`, and how a multi-RCPT delivery is invoked.
- Confirm eligible roots, reply cutoff, timestamp tolerance, storage TTLs and whether
  host notices should be offered. Keep c2 separate.
