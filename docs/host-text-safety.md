# Host-written email in Hourmere Cloud

**Owner decision, 2026-12-18.** Cloud Pro and Team custom workflow subjects
and bodies require **no per-booking recipient opt-in**. Only the booker may
receive custom copy. Every such message must let the booker unsubscribe or
report abuse. Either action blocks further custom copy from that organization
to that mailbox across all bookings. A plan alone never authorizes delivery.
Cloud uses built-in workflow copy by default. Leave the custom mail pilot off
pending provider and operator acceptance. Follow-up host notes stay off.

The [deployment guide](cloud-deployment.md#workflow-template-editor) covers current
startup checks, sender verification and emergency stops. The design and acceptance
criteria below use baseline references from `9b186d639`. `S/` means `apps/server/src/`
and `P/` means `packages/`.

## What can go wrong

With open signup, one person can control a host, create bookings against unrelated
addresses and schedule repeated mail. A compromised admin or full key can do the
same in a trusted team. Guests, recurring bookings, replacements and retries
multiply the impact. The first custom message can reach an unverified mailbox
before its owner has any chance to block the sender.

A forged security alert, payment request or auto-linked domain can look like
Hourmere support. Escaped HTML still leaves convincing plain text. Bounces,
complaints and spam traps can damage the shared domain and cause a transactional
provider to suspend even sign-in and cancellation mail. Limit who receives text,
isolate delivery, bound volume and make abuse stoppable even when the content
filter misses convincing prose.

## Where text enters mail

**Cloud transactional mail.** At dispatch, workers omit reschedule-request notes and
cancellation reasons from booker and guest mail on every plan, including queued
requests, retries and series. This protection is independent of both mail switches.
Stored details, authorized host copies and self-hosted mail are unchanged.

| Baseline surface and evidence | Cloud decision for the first release |
| --- | --- |
| Workflow email has paired subject/body per public locale. Bookers, guests and verified assigned hosts can be selected. The renderer can substitute names, event title/path, times and some personal booking answers (`P/workflows/src/definition.ts:83-110`, `P/workflows/src/variables.ts:11-38,85-101`, `P/workflows/src/email-attempt.ts:42-89`). | Only a booker-only action can carry custom copy. Reject mixed audiences on write. Use built-ins for older ineligible actions. Keep group and import exclusions, timer deduplication and lifecycle checks. No arbitrary addresses or test sends. |
| Configured follow-ups allow up to three rules with literal notes of up to 2,000 UTF-16 units. Dispatch reads the booking snapshot and filters the note with the instance flag (`P/scheduling/src/notification-settings.ts:73-76,99-127`, `P/notifications/src/scheduled.ts:296-301,335-355,441-464`). | Keep refusing explicit notes and omit saved notes at send time. Preserve reminders and note-free follow-ups. Future notes need the same mailbox blocks, attribution, budget and feedback controls. Core mail currently sends before recording its charge (`P/notifications/src/booking-email-send.ts:38-54`), so it needs a durable pre-send reservation first. |
| A host's request for another time validates a 2,000-unit note without the operator flag. Expiry mail to hosts omits it (`P/scheduling/src/bookings.ts:3545-3569,3589-3602`, `P/notifications/src/reschedule-request.ts:51-106`, `P/mail/src/booking.ts:655-679`). | Omit the note even for queued and replacement requests. Keep the request, meeting time, recipient-specific controls and authorized in-app detail. |
| Ordinary and series cancellations include reasons supplied by hosts or invitees (`P/notifications/src/index.ts:1263,1440-1453,1521-1522`, `P/notifications/src/series-notifications.ts:701-724`, `P/mail/src/booking.ts:840-843,1015,1083`). | Omit the reason on every Cloud plan, including queued, single-occurrence and bulk sends. Preserve stored reasons, authorized access, cancellation notices and calendar updates. |
| Booking subjects, bodies, calendar invitations and group host notices use names, titles and logistics. Manual links can become join buttons. Question labels and answers appear on host copies (`P/mail/src/booking.ts:743-761,807-852,863-873`, `P/notifications/src/index.ts:454-480,1371-1405`, `P/notifications/src/group-host-mail.ts:159-182`). | Keep fixed transactional layouts and recipient boundaries. Screen untrusted labels in subject, body, calendar and built-in fallback. Replace unsafe names/titles with localized generic labels. Keep legitimate meeting locations, join actions and calendar files in core notices only. Manual destinations remain a separate phishing risk. Never promote them into a template variable. |
| Poll and waitlist titles reach even verification mail. Invitations use team/inviter names, ownership and deletion notices use team names (`P/mail/src/meeting-polls.ts:119-140,209-221`, `P/mail/src/waitlist.ts:77-98,121-135`, `P/mail/src/team-invitation.ts:103-125`, `P/mail/src/index.ts:562-579`, `S/team-deletion-mail.ts:71-76,99-107`). | Treat these as untrusted single-line labels under the same screening rule. Preserve fixed wording, separate purpose limits and original audience. Sign-in and security flows never accept host templates. Open-time snippets only return a draft (`docs/mcp.md:428-434`). |

## Who can write and receive a template

**Separate switches.** Cloud startup requires explicit `FOLLOW_UP_HOST_NOTES_ENABLED=false`.
The pilot flag `CLOUD_WORKFLOW_TEMPLATES_ENABLED` defaults off. Only literal `true`
permits the pilot with all prerequisites in place. Self-hosted installations ignore
the pilot flag and use the host-notes setting for both features (default on).

| Deployment or decision | Effective behavior |
| --- | --- |
| Self-hosted, including unset deployment | Ignore the new setting and safety tables. Preserve existing defaults, notes switch, workflow coupling, variables, audiences, branding, limits and delivery. |
| Cloud with template switch off, Free, missing or cleared plan, restrictive override, suspended or outside pilot | No custom admission. Existing built-in workflows follow their own grant. Keep `mail.hostNotes` false in every Cloud case. |
| Cloud on, pilot approved, explicit Pro or Team | Require both effective `workflows` and `mail.templates`, instance readiness, a verified authorized writer and the delivery checks below. No operator plan override can raise a safety ceiling. |
| Unknown policy, authorization, safety state or readiness | Fail closed for custom text. Preserve authorization errors first. Return temporary unavailability on failed reads, show neutral UI and never disclose plan, reports or mailbox state publicly. |

**Plan checks.** A missing or cleared Cloud plan cannot grant `mail.templates`.
Discovery and use require a positive grant for the organization that owns the
workflow. Refresh on space changes and denial. Keep public instance data free of
tenant state.

**Writer.** Keep current verified identity, organization, scope, membership, SSO
and role checks. Apply the new policy to every locale on create (including the
existing pre-replay text check), merged edits, enable and synthetic preview.
Preserve recovery reads, disable-only, removal of custom content and deletion.
Return `invalid_workflow` for invalid text or the existing instance stop and
403 `entitlement_denied` with the denied key for plan restrictions. Never echo
the text. See `P/workflows/src/creates.ts:84-156,159-209`,
`P/workflows/src/updates.ts:77-87,124-148`, `P/workflows/src/preview.ts:100-117`
and `P/workflows/src/write-definition.ts:88-109`.

Record the authenticated author for each custom revision and the enabling actor
on activation. Team ownership alone supplies neither (`P/db/migrations/0076_workflow_definitions.sql:13-38`).
Require both accounts still verified and authorized in that space at dispatch.
Bind approvals and enrollments to the revision and current safety generations.
Missing provenance, old captures and carried timers cannot acquire permission
retroactively. Re-save and explicitly activate for future bookings.

**Recipient.** Match the captured claim to the live booker and normalized
mailbox. An eligible workflow can send its first custom message without any
action by the booker. Leave booking confirmations unchanged. Never redirect
a claim to a guest, host or another mailbox. A booker or assigned-host change
or a handoff invalidates prior custom captures. Keep chain counts and mailbox
blocks intact. This path grants no marketing permission.

Use built-ins for immediate creation, cancellation and series during the pilot.
Before marking, use the localized built-in pair if the locale is missing, the
template grant was lost, cooldown applies, a stop is active or custom rendering
fails. Pin that choice across retries. A mailbox block or exhausted budget
skips the optional custom send entirely. Never replay a missed send.
Preserve the stronger workflow-wide skip, suppression and lifecycle decisions
(`P/workflows/src/dispatcher.ts:263-295,328-336`,
`P/workflows/src/email.ts:160-179,224-239`).

## What the recipient sees

1. **Plain text only.** The per-locale ceilings are 120 UTF-8 bytes for the
   host subject and 2,000 for the body, before and after substitution. Keep the
   complete prefixed subject within 200 bytes. Limit the body to 20 lines. Use
   the same body ceiling for any future notes in addition to their stored bound.
   Keep existing outer bounds of 200/8,000/16,000 bytes for subject, source body
   and expanded body (`P/workflows/src/limits.ts:14-19`). Reject oversize input
   without truncation. Budget mandatory copy separately so the footer always fits.
2. **One validator for write, preview and send.** Check raw input before trimming.
   Reject malformed Unicode, header breaks, C0/C1 controls, bidi controls,
   invisible format characters and Unicode line separators. The only exception
   is body LF including normalized CRLF. Normalize to NFC, trim and reject empty fields.
   Allow only code-formatted `{{booking.start}}` and `{{booking.end}}` in custom
   bodies, no subject variables, answers, names, paths or recursive expansion.
   Render once, check the complete joined result again, escape HTML and isolate
   direction per line. Keep the checks in `P/workflows/src/definition.ts:243-267`
   and `P/workflows/src/email.ts:81-157`. No host HTML, Markdown rendering,
   style, tracking, images, calendar parts or attachments. Skip tenant branding
   for protected mail, since it can append a CID logo after rendering
   (`P/notifications/src/booking-email-send.ts:27-35`, `P/mail/src/branding.ts:43-75`).
3. **No host links, even on verified domains.** Domain ownership does not control
   redirects or later changes. Reject schemes, scheme-relative URLs, bare domains
   including IDNs, IP literals, email addresses and disguised links. Check a
   bounded NFKC/case-folded detection copy with Unicode dots, spacing around
   separators, encoded delimiters and common “dot” disguises normalized. Check
   across placeholder boundaries. Reject ambiguous encodings. Never fetch a URL.
   Apply the same text/link checks to untrusted labels, with a 120-byte single-line
   ceiling. HTML escaping and `linkableUrl` alone allow auto-linking or arbitrary
   HTTP(S) targets (`P/mail/src/text.ts:53-60,99-104`). Only the server appends
   exact HTTPS paths for this delivery's unsubscribe and report actions on the
   configured Hourmere origin. No custom domains, redirects, management secrets
   or host-supplied URL components in protected mail.
4. **Immutable identity.** Use an operator-controlled Hourmere From and envelope,
   one To, no host Reply-To, CC, BCC or arbitrary headers. Prefix the subject with
   localized “[Booking host]”. Above a visibly separated, quoted message show
   “Message from your booking host, {safe public name}, sent via Hourmere” and
   the meeting time. Use a generic host label if necessary. End both text and HTML
   with “Hourmere never asks for a password or payment here.” Include visible
   one-click **Unsubscribe from this organization's host messages** and
   **Report abuse** links in every custom message. Explain that either action
   stops this organization's custom messages and leaves essential booking
   notices intact. No plan, logo or `branding.hideAttribution` can remove
   these. Translate the wrapper and pages for all public mail locales, with a
   complete English fallback. Preview uses inert examples.

## How many can be sent

Keep the shared ledger and all sliding limits in
`P/notifications/src/workflow-mail.ts:36-81,84-151` and `S/config.ts:428-446`.
By default, workflow admission stops at 100 shared sends/hour, 20 workflow
sends/hour or 5 workflow sends/hour per personal or team organization across
all definitions (`P/notifications/src/mail-limits.ts:72-85`). For a positive
global cap use the lesser of the workflow cap and floor(global / 5). Intersect
the owner cap with `workflows.mailPerHour`. Keep 1/hour and 3/24h per normalized
workflow address across the instance, including hosts. Zero global removes only
the global limit today. Require positive bounded caps for the Cloud pilot.
Never spend the core host reserve or replace these checks with web rate limits.

Apply these **additional** limits together, using database time and rolling windows.

| Scope | Pilot admission rule |
| --- | --- |
| Signup, organization creation or plan change | No custom sends for 24 hours after the latest of either account's signup, space creation, plan assignment/change, grant restoration or operator reinstatement. Permit valid drafts. Derive plan transitions from `P/db/migrations/0218_organization_entitlements.sql:93-104`. Missing evidence denies delivery. |
| First seven days after that latest event | After cooldown, at most 5 custom deliveries per 24 hours per organization and per responsible account across all its spaces. |
| Thereafter | 40 per organization and 20 per account per 24 hours. Charge both author and activator, once if identical. No reset on edits, keys, plan changes or creating another space. |
| Booking and mailbox | One distinct recipient and at most two custom messages over the original booking and all successors combined. At most two per mailbox per rolling 24 hours instance-wide, across organizations and any future note channels. |

At capture retain current intent precedence (`P/workflows/src/capture.ts:194-208,253-262,371-397`).
At each attempt lock identities in order, organization, shared mail budget,
then lifecycle rows as today (`P/workflows/src/dispatcher.ts:72-109`). Under
that fence re-read policy, writer eligibility, live booker identity, organization
mailbox blocks, provider suppressions and usage. Atomically commit the workflow
reservation, shared charge, unique custom charge per recipient claim, attempt
identity, audit and dispatch marker. Use a separate purpose-keyed digest for
the cross-channel mailbox limit. Keep booking
counts through the chain's lifetime. Deleting a definition cannot refund usage.
Exhaustion or mailbox blocking terminally skips the optional send. Never turn a
quota failure into a second attempt via another sender.

Immediately before SMTP, extend the current run/token check to recheck the
lease, policy generations, live grant, mailbox block, suppression and stop state.
Serialize final authorization for every custom attempt, including retries,
with unsubscribe, report and operator or automatic stops. A block or stop
committed first vetoes handoff, even after marking. Settle as a terminal skip
and retain the charge without scheduling a retry. An already authorized
in-flight exchange can finish. Never hold the budget lock over SMTP. Only proven
`known_not_sent` may retry within the existing window, recounting and moving
the same charges forward with a fresh attempt ID. Rejection, ambiguous
acceptance and abandoned markers are final
(`P/workflows/src/email-attempt.ts:229-235,251-330,339-406,410-430`,
`P/workflows/src/dispatcher.ts:240-260`).

## Reports, feedback and emergency stops

**Recipient controls.** Issue separate random 256-bit tokens for unsubscribe
(`/booking/host-mail/stop`) and report (`/booking/host-mail/report`). Bind each
to its purpose, delivery, organization and normalized mailbox for 30 days.
Reuse the fragment handling and POST protections in
`S/waitlist-confirm.ts:1-2,35-45,69-103,132-140`. Clear fragments immediately
and store only keyed digests. A user-activated click on either link submits
that action by same-origin JSON POST without sign-in, a form or a second
confirmation. GET/HEAD and scanner previews alone must be inert. When the
client cannot establish user activation, show one explicit action button
instead of submitting automatically. Use no cookies, redirects, referrer,
cache or analytics. Bound bodies to 1 KiB and throttle by keyed IP and token
digest across replicas. Accept both actions even while suspended. Give a
neutral reply for invalid, expired, used or unknown tokens. No mailbox lookup,
free text or booking authority.

Either action atomically blocks custom copy for the pair of organization ID
and normalized mailbox digest across all workflows, bookings and successors.
Keep the block through token expiry, plan changes and reactivation until
reviewed removal or organization purge. A report also opens a private operator
case and alerts on call. Deduplicate by delivery and action so an unsubscribe
never counts as a complaint or prevents a later report. Never reveal to hosts
who unsubscribed or reported, or which mailboxes are blocked. Leave other
organizations and essential notices unaffected by this block. Provider
suppressions still win.

**Verify attribution before rollout.** The dedicated agent uses its own webhook
verification key. Prove that the relay returns each `X-Hourmere-Reference` in
signed feedback together with the expected agent, recipient and stable request ID.
Neither timing nor a local Message-ID identifies the sending organization.
Unresolved or malformed feedback must never count against a guessed organization.
Follow the [feedback acceptance checks](cloud-deployment.md#sender-feedback-and-emergency-stops).

Preserve mailbox suppression even if attribution fails. Keep immediate hard
bounce/complaint and three uncleared soft bounces in seven days, including
erased mailbox protection (`P/db/src/mail-feedback.ts:22-29,45-57,93-185,203-223`).
Never repurpose the erased list or undo it when restoring templates.

**Automatic action.** Evaluate on feedback/report and every minute. Over the
last seven days by send time, let N be distinct custom recipient claims accepted
by the provider or proven submitted by matched feedback. Count each claim once
per signal, even across retries. Exclude built-ins, denied, rejected, known
unsent and unresolved attempts. Track unknowns separately. Compute rates per
organization and separately across the custom sender. Divide distinct affected
claims in that cohort by N for each rate. For N = 0 show no rate. Use receipt
time for absolute incident counts. Apply a transition only once per incident.

| Signal | Automatic suspension |
| --- | --- |
| Complaint or recipient report | Suspend the organization on one attributed provider complaint or reports from two distinct mailboxes in seven days. Alert on the first report. Suspend instance-wide on at least two provider complaints and a complaint rate of at least 0.1%. |
| Hard bounces | Suspend the organization at three in 24 hours or at least 5% with N ≥ 20. Suspend instance-wide at 5% with N ≥ 100. |
| Soft bounces | Alert at 10% with N ≥ 20. Suspend the affected scope at 20% with N ≥ 50. |
| Blind or unhealthy sender | Suspend instance-wide on provider suspension, failed correlation proof, unresolved custom-agent feedback after 15 minutes or a monitor heartbeat older than five minutes. Check freshness at dispatch. Silence alone is not proof of health. |

Page on late complaints outside the rate window and apply the single-complaint
stop while attributable. Monitor sends, skips by reason, unknown outcomes,
callback errors, unmatched events and feedback lag. Require a daily end-to-end
health check using an operator-controlled destination. Register probes before
submission and match them exactly. Keep them out of tenant counts, sender
rates and unmatched-event alarms. Failed or expired proof disables custom mail.

**Operator control and audit.** Use the [operator CLI](cloud-deployment.md#sender-feedback-and-emergency-stops) with `show`,
`suspend` and `resume` for an organization UUID or the entire instance. Require
expected revision, operator ID and ticket for changes. Automatic and manual
stops use the same persistent state. Increment a generation on every transition
and on grant loss, including a cleared plan. A global stop dominates local resume. Keep stops
through restart, plan changes and upgrades. Require investigation, restored
health, explicit operator release and fresh workflow activation. Keep the
original evidence. Require active rate breaches to clear and record the last
reviewed complaint so a replay cannot immediately suspend the sender again.
Never replay skips. Leave core notices, abuse intake, suppression and sign-in running.

Preserve the allow-listed workflow audit (`P/db/src/audit.ts:111-126,268-291`).
Use a separate restricted append-only journal for unsubscribes, denials, fallback,
attempts, outcome, reports, threshold evidence and stop/resume. Commit changes
with their audit. Record time, scope, opaque IDs, actor class, revision, reason
code, counts and old/new state as applicable. Never log copy, answers, raw
addresses, tokens, URLs, SMTP responses or callback payloads. Keep per-delivery
evidence and report dedupe for 37 days, matching feedback retention. Expire
unused tokens and stale windows in bounded jobs. Keep de-identified control
history for 180 days. Integrate purge and restore exclusions, dropping identity
links on erasure without resetting active safety counters or losing mailbox blocks.

## Rollout and implementation contract

The dispatch filter, template controls and sender monitoring are implemented.
Keep the pilot disabled until end-to-end acceptance of the dedicated sender,
feedback correlation and recovery procedures.

Stop old writers and workers before applying migration 0222 with both Cloud text paths off.
Reject template enablement at startup for web, worker and all
roles unless workflows, schema, matching policy version, canonical HTTPS origin,
dedicated authenticated SMTP sender, positive caps, recipient control keys and signed
feedback configuration are present. Use `MAIL_WEBHOOK_SECRET` for core feedback and
`CLOUD_HOST_MAIL_WEBHOOK_SECRET` for the dedicated agent.
Preserve every other Cloud veto. Require operator confirmation of provider
acceptance of this use, separate sender subdomain and credentials, SPF/DKIM/DMARC
alignment, feedback proof and tested stops. Shared provider-account suspension
remains possible. Start with an explicit organization allowlist. Expand only
after reviewing pilot rates. Roll back by suspending globally first, disabling
the template switch everywhere and retaining feedback, unsubscribe and report processing.

| Release check | Contract | Acceptance evidence |
| --- | --- | --- |
| 1. Existing mail | Strip reschedule-request notes and ordinary and series cancellation reasons at Cloud dispatch regardless of template setting or tier. Keep follow-up notes off. | With the notes flag false, assert distinctive prose is absent from text and HTML for bookers and guests as applicable, including queued, replacement and bulk sends. Verify core actions, stored detail, calendar updates and self-host parity. |
| 2. Storage (migration 0222) | Private scope state/generations, author and activator provenance, unsubscribe/report token digests, unique organization/mailbox blocks, chain counts, charges, attempts, feedback links, reports and restricted journal. Enforce tenant-scoped references, uniqueness, time indexes and bounded cleanup. | Populated predecessor, fresh install, no-op rerun, generated DB types, migration object expectations and `checkConstraintCoverage`. No inherited approvals. Purge/restore cannot reopen sends. |
| 2. Policy and editor | Split config, discovery and effective admission. Keep `createWorkflow`, `updateWorkflow`, `previewWorkflow` and their existing MCP/CLI mappings (`scripts/interface-parity.json:166,194-195`). Update OpenAPI, generated types, en/zh-CN UI, workflows, notifications, plan and deployment guides. | Test all roles, flags, tiers, clear, restriction, cross-space key, replay, preview, stale enable, disable recovery, unknown readiness and self-host parity. |
| 2. Rendering and recipient controls | Apply content, attribution and both one-click links to text and HTML. Keep actions outside the management API. | First eligible send without recipient action, booker-only audience, locale fallback, Unicode and split links, unsafe labels and branded MIME. Verify one activated click, no POST on scanner GET/HEAD or scripted preview without activation, and the fallback button. Test wrong purpose/tenant, expiry, concurrent replay, report after unsubscribe, durable blocks across bookings and isolation across organizations. |
| 2. Delivery and limits | Extend capture, marker, retry and final authorization. Enforce cooldown, rolling caps and chain limits across replicas. Route custom copy only through the dedicated sender. | Race the last slot, downgrade, writer revocation, mailbox block and stop before SMTP. Exercise new accounts across teams, reschedules, series, deletion, known-unsent retry, unknown outcome and no backfill with fake transport. |
| 3. Feedback and operations | Signed event correlation, rolling metrics, alerts, durable stops, operator audit and explicit recovery. Keep enablement off pending acceptance. | Fake signed batches, duplicates, out-of-order and cross-tenant events for one address, threshold boundaries, stale health, erased suppression, redaction, restart and rollback. Require separate operator evidence of actual provider correlation before pilot. |
