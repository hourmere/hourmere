# Calendar replies by email

This is a proposed design. Today Hourmere sends calendar invitations but does not process
calendar replies. Declining in a calendar leaves the Hourmere booking confirmed. Invitees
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

For new eligible roots, pin a dedicated inbound address as the iCalendar ORGANIZER for
the entire UID lifetime. Keep ordinary SMTP From and Reply-To behavior. Use an opaque
random routing token with at least 128 bits of entropy, for example
`rsvp+<token>@<dedicated inbound domain>`. A provider that rewrites plus tags can instead
route short aliases such as `rsvp-<token>@<dedicated inbound domain>` if it preserves
the original SMTP recipient. Scope the lookup to the authenticated receiving domain and
instance, then bind the token to one organization, root and pinned organizer. Store a
lookup digest and keep the address needed for future outbound calendar messages protected.
A compact signed alias is an alternative if it fits mail address limits and supports
key rotation and revocation. Keep booking IDs, emails and booking-management tokens out
of the alias. A root-wide alias lets all copies preserve the same organizer. Its holders
include invitees, guests and anyone they share the calendar with, so it cannot prove
attendee identity. Keep old domains and aliases routable through their supported booking
lifetimes. Invalidation stops reply writes without changing an issued organizer.

Set `RSVP=TRUE` on eligible REQUEST attendee entries only in deployments whose receiving
path has passed real-client acceptance. Issuance does not depend on guessing a recipient's
client. Leave other entries and existing booking chains on the current invitation
behavior. Use the issuance snapshot to distinguish recipients accepted by outbound SMTP
for an eligible REQUEST from addresses that merely appear on a calendar copy. Route-token
invitations require actual SMTP and sensitive-mail handling that suppresses MIME debug
logging. If the feature is later turned off, preserve already-issued organizers for normal
updates and CANCELs, stop soliciting and processing replies, and keep their addresses
routable for the supported lifetime. Use a receipt-time enablement generation so queued
mail from a disabled interval cannot be processed after re-enabling.

| Deployment | Options | Recommendation |
| --- | --- | --- |
| Self-hosted | A dedicated mailbox with IMAP polling, a provider's signed inbound webhook, or a local receiving MTA that submits through an authenticated private ingress. A plain per-instance mailbox is suitable for the current manual runbook. | For an operator who already has a capable mailbox/MTA, start with IMAP over TLS or the trusted local handoff. Require raw MIME, trusted original envelope-recipient and authentication metadata, and a dedicated mailbox/credential. IMAP must use a durable mailbox UID/UIDVALIDITY cursor, bounded batches, and acknowledge or remove mail only after a durable outcome. A compatible signed webhook avoids polling when the operator already has one. |
| Hourmere Cloud | Provider inbound webhook on a dedicated Cloud reply subdomain, or a dedicated Cloud-operated MTA if the provider does not meet the receive contract. | Evaluate Resend, already an outbound SMTP option, first. Its signed `email.received` event can trigger authenticated retrieval of the original message and receiver-computed authentication results. Public documentation describes its `received_for` field as derived from `Received` headers. Confirm an authoritative SMTP envelope recipient with the intact alias, independently of visible recipient headers, before choosing the adapter. Use a controlled receiving MTA if the provider cannot meet that contract. |

Ingress should accept only the configured webhook account and event type, authenticate the
raw request and timestamp before trusting payload fields, and durably queue the provider
receipt before returning success. The provider adapter uses service credentials to fetch
bounded raw mail and attributes it to the configured instance. A received mail ID and a
verified webhook prove who delivered the event. Attendee authorization is a separate check.
[Resend inbound mail](https://resend.com/docs/dashboard/receiving/introduction) ·
[Webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests) ·
[Received email fields](https://resend.com/docs/api-reference/emails/retrieve-received-email)

### Owner prerequisites

- Provision a dedicated receiving domain/subdomain with MX and an actual mailbox, MTA or
  inbound provider. Keep normal transactional and support mail on their existing routes.
  Verify address length and exact alias preservation from SMTP reception to the adapter,
  including when header To differs from envelope RCPT TO. Keep the outbound SMTP sender
  verified and check delivery with the new organizer address and `SENT-BY`.
- For a webhook, provide an HTTPS endpoint and ingress/body limits, enable the inbound
  event, and provision separate signing and retrieval credentials with rotation and
  access controls. For IMAP, provide TLS and a mailbox-scoped credential. A trusted
  receiver must preserve original recipients and supply trustworthy sender authentication
  on both paths. Where metadata is conveyed via a header, the receiving boundary must
  strip untrusted copies and attest to which hop inserted its own result.
- Approve provider/mailbox retention, deletion, access and applicable data residency
  before live mail. Configure quotas, monitoring, cleanup, and ownership of abuse,
  rotation, outages, and old-domain continuity. For Cloud, approve tenant-scoped rollout
  and a way to stop processing and retrying an affected inlet.
- Provide a staging instance, receiving domain and controlled client accounts for the
  real-client matrix below. Repository fixtures can exercise application behavior with fake
  transports. Actual delivery, original-recipient provenance, authentication evaluation,
  provider retention, and client organizer handling require owner-provisioned infrastructure.
  Until then keep the feature off and use the existing manual runbook.

## Matching and ordering

Process mail using the following gates, with a single outcome for each delivery.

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
2. **Resolve the issued REQUEST.** Use verified SMTP recipients to resolve one
   unambiguous instance, organization and root. Drop a delivery addressed to multiple
   eligible routes. Compare UID exactly after iCalendar decoding, and
   compare ORGANIZER with the actual issued organizer and receiving alias. Match to
   the current confirmed leaf booking and its exact issued REQUEST sequence and recipient
   record. An old sequence is stale even with a newer DTSTAMP. A future or unissued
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
booking and stable attendee ID. Keep a bounded, tenant-scoped issued invitation record for
each eligible recipient (pinned identity, revision, address, first issuance, SMTP
acceptance marker). Reuse the same identity and snapshot on an outbound retry. SMTP
acceptance confirms handoff. Use the first trusted receipt time to apply the late reply
cutoff of 24 hours after that revision's scheduled end. The booking and issuance checks
still apply at processing time. Keep RSVP state with the associated booking and
delete it with the attendee/booking under normal data retention. Hold receipt/dedupe
metadata only for the applicable retry/replay period. Never use a raw-mail archive as
the source of attendance state.

## Threat model

| Threat | Design control and remaining limitation |
| --- | --- |
| Spoofed sender | Require a trusted receiving MTA/provider result demonstrating SPF pass for the SMTP MAIL FROM domain aligned with the parsed RFC 5322 From domain, or DKIM pass aligned through the signing domain. A trusted DMARC pass for that same From is sufficient evidence of alignment. A bare SPF or DKIM pass, a DMARC policy string, and an inbound message's own Authentication-Results header convey no authority. For provider aggregate results with ambiguous `gray`/null outcomes, require separately attested alignment or ignore. SPF can break through forwarding and DKIM can break when content is rewritten. A DMARC pass also leaves message integrity unproven, for example with SPF-only evaluation or a partial-body DKIM signature. A sender who knows the shared alias and can forge the invited From with valid domain alignment, or controls the invited mailbox, can still change that attendee's RSVP. Enable this status-only profile only with explicit owner acceptance of those risks. This profile lacks the S/MIME origin authentication specified by iMIP. [DMARC](https://www.rfc-editor.org/rfc/rfc9989.html) · [Authentication-Results trust boundary](https://www.rfc-editor.org/rfc/rfc8601.html#section-5) · [DKIM body length](https://www.rfc-editor.org/rfc/rfc6376.html#section-8.2) · [iMIP security](https://www.rfc-editor.org/rfc/rfc6047.html#section-2.2) |
| Forged or leaked routing token | Verify webhook authenticity separately. Scope high-entropy aliases to the trusted recipient domain/instance and bind them to the issued UID, organization and organizer. Use a uniform response for authenticated non-matches and rate limits per inlet and recipient budget. A leaked alias alone cannot write state. Restrict token access and redact it from diagnostics. |
| Replay and out-of-order mail | Verify webhook timestamp and delivery IDs, then enforce booking state, exact issued sequence, bounded sent/received times and atomic per-attendee ordering. Duplicate transport delivery, semantic replay and a late/cancelled revision cannot emit another notice. No user-supplied Date or transport arrival time decides which status wins. |
| Oversized or malicious MIME and attachment bombs | Cap both encoded stream and decoded bytes, calendar content lines/property sizes, parts, nesting and processing time. Starting limits for validation are 64 KiB webhook JSON, 1 MiB raw MIME, 64 KiB total decoded calendar data, 32 parts, and MIME depth four. Enforce streaming limits with missing or dishonest lengths. Support bounded 7bit, 8bit, quoted-printable and base64. Decode transfer encoding before unfolding calendar lines and require valid UTF-8 with a UTF-8 charset parameter for non-ASCII content. Never expand archives/TNEF, decompress attachments, recurse into attached mail, fetch in-message URLs, or render HTML. Use only authenticated provider metadata to retrieve original data from allowlisted HTTPS endpoints with redirects disabled and a bounded response. Ignore binary attachments within the overall budget. Verify ceilings against real samples before launch. |
| Injection or roster disclosure | Only normalized enum, persisted attendee identity and safe timestamps reach the host-facing surface. Apply existing escaping to stored display names. Discard mail subjects, free text, URL, HTML, attachment names, calendar `COMMENT`, `DESCRIPTION`, `ATTACH`, `VALARM` and arbitrary parameters. Recheck current host access for display and any notice; no exposure in public, invitee-management or cross-space views. |
| Loops, bounces and auto-replies | Ignore DSNs, autoresponder/list traffic and unrecognized mail before applying state. Never reply or bounce from the app. Queue at most one logical notice per committed status transition, separately from booking lifecycle mail. Any host email goes only to a currently authorized host and carries no calendar attachment. Recheck authorization, revision and current transition before dispatch. A newer same-status watermark leaves the transition current. An SMTP handoff already in flight cannot be recalled and an uncertain handoff can still deliver twice if retried. |
| Raw mail privacy | Prefer durable provider pointers and bounded in-memory processing. If an IMAP/MTA path must spool raw bytes for retries, use encrypted, access-controlled temporary storage with deletion on terminal processing and a 24-hour hard TTL, including failures. Keep redacted outcome codes, counters and opaque correlation IDs for at most 30 days. No bodies, subjects, addresses, raw headers, alias tokens or signed download URLs in general logs, job payloads, failure reports or host messages. Align mailbox/provider retention, backup behavior, operator access and privacy disclosures before enabling. |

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
| Inbound endpoint and auth | Private provider ingress with bounded raw-body signature verification, timestamp, account/domain and event validation. Define the trusted receipt/envelope contract for all adapters. | With fake signed events, valid input durably records one receipt, including on retry. Wrong account or domain, tampered body, old timestamp and unsigned input never queue a job. Spoofed To and authentication headers cannot replace receiver metadata. Return a retryable failure on a transient durable-store error. |
| MIME extraction and limits | Stream bounded MIME and decode supported calendar parts. Discard everything outside the reply representation. | Read single-part, multipart, quoted-printable and base64 fixtures. Reject disagreeing methods, multiple candidates, nested attached mail, malformed encodings, unsupported charsets and limits at each boundary. Confirm the reader stops on a streaming overrun and never fetches a calendar URL or expands an archive. |
| iTIP REPLY parser | Parse the supported single-event iTIP profile into typed fields. | Accept all three statuses and sequence zero with an omitted SEQUENCE. Validate correctly folded UTF-8 and valid mailto encoding. Reject non-REPLY, duplicate or missing identity fields, invalid timestamps, invalid PARTSTAT, delegation and recurrence. Discard all free text, HTML and optional fields. |
| UID, organizer and attendee matching | Match issued REQUESTs and current booking-attendee rows using trusted recipient and sender evidence. | Booker and distinct issued guest can each update only their own row. Reject a valid alias paired with the wrong UID or organizer, a cross-tenant UID, an unissued or ambiguous guest, a host alias, a forwardee, an unaligned From, and any forged trust header. |
| RSVP persistence and migration | Tenant-scoped issuance and current RSVP storage, keyed by stable attendee identity and separate from no-show. Reserve a new migration number and ship expectation and constraint coverage. | Upgrade populated predecessor data, verify preserved bookings and no-show rows, fresh install and no-op rerun. Enforce scoped FKs, permitted statuses and uniqueness; prove deletion cleanup and no writes to booking lifecycle fields. |
| Idempotency and out-of-order handling | Transactional current-revision recheck, ordering watermark and unique transition notice event. | Double delivery, changed Message-ID, delayed older same-sequence response, equal-stamp conflict, later same-status response, future DTSTAMP and old/future sequences converge as specified. Race a reply against cancellation and rescheduling. The successor never inherits the response and a superseded revision cannot start a notice dispatch. |
| Worker, retry and failure log | Durable leased receipt processing with finite backoff, per-inlet limits and redacted outcomes. | Inject retrieval and database failures, restart after claim and after commit, and verify recovery without duplicate state/notice. A reply racing SMTP acceptance followed by commit failure waits for durable acceptance or expires without a write. Permanent invalid mail stops retrying. Exhausted retries leave a safe reason only. Raw spools expire on schedule. |
| Host notification and display | Show localized RSVP intent in the authorized booking view, with optional host notice from committed status transitions. | Current eligible hosts see only their booking's status in en and zh-CN. Absent reply has neutral wording. Public, invitee, non-host and wrong-space readers see no RSVP fields. Reverse the notice job order and revoke access or supersede a revision before dispatch to prove stale notices are suppressed. No raw mail appears in the UI or notice. |
| Calendar write-back interplay | Keep Google, Microsoft and CalDAV host copies, conference mirrors and provider responses on their existing paths. Protect host-copy suppression and collective host-address privacy. | With fake providers, a reply causes zero calendar, conference, reminder, payment or booking lifecycle jobs. Existing normal REQUEST/CANCEL and write-back tests still pass, including a host with a provider copy and a collective invite with hidden host addresses. |
| Feature flag and old bookings | Start off by default and gate issuance and processing. Start rollout with newly created roots using the ordinary individual booking mail path (single-host, round-robin or collective). Exclude imports, group seats, series and departure handoffs initially. Preserve established organizers and UIDs. | Off by default preserves today's emails and blocks RSVP writes. Enable only where the inbound route is ready. Eligible new roots pin once across retries, reschedule and cancellation. No backfill, organizer replacement or unsolicited re-invitation. Disabling preserves pinned organizers, stops solicitation and writes, and prevents disabled-interval deliveries from applying after re-enabling. |
| Abuse tests | Exercise sender, token, payload, retry, loop and privacy controls using fake receivers and bounded payloads. | Spoofed webhooks, a valid alias with an unaligned spoofed From, and aligned same-domain mail with a different local part cannot set another user's response. Test malicious/oversize inputs, spooled-text deletion, limits, forged headers, auto-replies and repeated invalid mail. Rejected mail cannot mutate bookings or disclose lookup results through responses or logs. |
| Real-client acceptance | Qualify Gmail, Outlook and Apple against the staging receive path first. Capture remaining clients for compatibility coverage. | Run the client matrix and document actual accept/decline/tentative routing, sender evidence, booking revision, guest isolation, host visibility and unchanged booking state. Verify update/cancel with the pinned organizer. Keep unvalidated or unsupported deployments off, with their ordinary manual handling documented. |

## Decisions to confirm before rollout

- Approve the strict alignment and exact-address policy with its expected compatibility
  losses, and the residual same-domain risk for status-only writes.
- Choose Cloud transport after proving original envelope recipient, bounded raw access,
  trusted authentication and acceptable retention. Approve the staging domain and accounts.
- Confirm eligible roots, reply cutoff, timestamp tolerance, storage TTLs and whether
  host notices should be offered. Keep c2 separate.
