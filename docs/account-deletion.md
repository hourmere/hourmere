# Account and team deletion

[Browser deletion and recovery](https://hourmere.com/docs/account-deletion) are
implemented for accounts and teams. `ACCOUNT_DELETION_ENABLED` defaults to `false`
on Cloud and self-hosted installations. Keep it off pending acceptance. Before
enabling it, verify [purge and restore procedures](deletion-operator.md) on the
deployment. Turning it off during a pending request stops recovery and purge
without restoring access or extending either deadline.

The numbered requirements below describe the design against baseline `f5108186`.

**Deadline.** [Terms](../apps/site/src/pages/terms.astro#L146) (lines 146–149)
give us 30 days to delete Customer Data except required legal records, then at most
30 more for backups. [Privacy](../apps/site/src/pages/privacy.astro#L691)
(lines 691–730) describes email requests, team admission exceptions and roughly
five weeks of backups today. Keep the existing database backup rotation and
verify the P7 expiry bound before rollout. Align both notices and keep the
separate privacy-request channel.

## Who can start or stop deletion?

**A1 · Self only.** Accept a same-origin browser POST from the verified account
holder after fresh sign-in or single-use confirmation at the existing verified
mailbox. Bind proof to actor, session, target, action and preview revision, expire
after ten minutes and consume inside the write transaction. GET only displays
the warning. Reject API keys, OAuth/MCP, impersonation and stale proofs. Follow
`apps/server/src/sso-fresh-proof.ts:133–148,212–228`. Show the irreversible
effects, both P1 deadlines in UTC and the export option before confirmation.

**A2 · Ownership.** Include the personal organization automatically
(`packages/auth/src/organizations.ts:75–83`). For each team, exclude pending
accounts and the departing user. Require an active owner and, where enforced,
an accepted SSO recovery owner. For account deletion only, allow each failing
team if it is already pending deletion at this user's request. Bind the account
request to those team generations. No need to wait for team purge. Otherwise
offer transfer where enabled (only acceptance counts,
`apps/server/src/ownership-transfer.ts:621–667`) or request team deletion first.
Never quietly promote another member.

Serialize account requests, team requests, cancellations and purge claims with
role changes and departures. Follow `docs/data-model.md:1944–1967` for actor
locks, then lock affected organizations for update in ID order, memberships
and SSO policies, then linked request rows in stable subject order. Retry if
the affected set grows. After waiting, validate proof where required, generations
and P1 time limits, then recompute ownership for the proposed state before
committing. See `packages/auth/src/team-owner-continuity.ts:5–19` and
`packages/auth/src/sso-recovery-membership.ts:149–163`.

- Cancelling the account leaves team requests and clocks intact. After signing
  in again, the restored owner may cancel each eligible team separately under P1.
- If team cancellation wins the lock first, check the team as active and block
  any dependent account deletion until ownership is resolved. If the account
  request is already pending, never let another owner revoke it. Reopen the
  team only if it passes both checks without pending accounts. Otherwise require
  the affected holder to cancel account deletion first, then retry team recovery.
  A fresh account request must pass A2 again.
- At account claim, recheck continuity. A linked team may still be pending,
  irreversibly purging or already purged. Its earlier or equal cancellation
  cutoff has passed. Never claim against a reopened team lacking continuity.

**T1 · Team only.** Keep native deletion closed
(`packages/auth/src/organization-context.ts:88–95`). Require the active team's
verified owner, including on retry. Admins and custom roles cannot substitute.
First confirm the exact current slug and preview of member, booking and integration
impact. Then approve a separate, explicitly destructive action with fresh mailbox
proof or enforced SSO step-up per `docs/team-ownership-transfer.md:66–79`.
Recheck role, target and preview under lock. Invalidate stale previews.
Notify each member privately of the request, both P1 deadlines in UTC,
consequences and subsequent cancellation. Provide a receipt for checking completion without retaining a
mailing list. Leave personal spaces and unrelated teams accessible.

**P1 · One clock per subject.** Commit a unique open request, random generation,
database instant T, both deadlines, access barrier and durable work intents
atomically. Replays return the original dates without repeating work. Use elapsed
hours. Show both deadlines in confirmations, receipts, notices and status,
with exact UTC dates once committed. For teams replace “You can cancel” with
“Eligible owners can cancel” in this account wording.

> Access stops immediately. You can cancel before [D_cancel UTC] (28 days).
> After that, deletion is irreversible. We will finish deleting in-scope live
> data before [D_purge UTC] (30 days). Backup copies expire within a further
> 30 days.

- `active → pending` at T. Allow only status, cancellation, required notices,
  cleanup and financial settlement for that subject.
- `pending → active` only before `D_cancel = T + 672 h` by cancellation.
  At the cutoff, cancellation closes even if the worker is late.
- `pending → purging` on claim at or after D_cancel. Complete
  `purging → purged` before `D_purge = T + 720 h`. Delays never reopen recovery
  or move either deadline.

For account recovery send a new, rate-limited one-use mailbox challenge that
authorizes only an explicit cancel POST. Give identical public responses for
unknown addresses. For teams, bind recovery to the request instead of an active
team selection. Require an owner at T who still holds that membership and a live
account, with fresh T1 proof. Allow SSO solely for this challenge. A suspended
sole owner must recover the account first. Under A2 locks check generation, proof and database
wall time **after** waiting. A stale worker must stop after cancellation.

Require new sign-in and reconnection. Restore eligible configuration as unpublished,
revalidate memberships and require explicit republication. Revoked keys, invitations and discarded jobs stay inactive. Meeting
cancellations and refund obligations stand.

## What stops at T?

**A3 · Account boundary.** Revoke all sessions, sign-in links, API keys, OAuth
codes, access and refresh grants, consents, MCP access, SSO proofs and delegations.
Logout alone misses offline grants (`packages/auth/src/mcp-oauth.ts:558–578`).
Deny issuance, refresh, signup collisions and personal-space bootstrap before
`packages/auth/src/index.ts:548–566`. Suspend team membership and host eligibility,
retire outstanding transfers and invitations issued by the user, and deactivate
affected event types and routing destinations. Adapt the safeguards in
`packages/auth/src/team-member-removal.ts:67–153` and `docs/notifications.md:3–12`.
The removal endpoint excludes self-removal. Keep surviving teams' own credentials and resources.

**T2 · Team boundary.** Clear active team selections. Revoke team delegations
and team OAuth/MCP grants (`packages/db/migrations/0016_mcp_oauth.sql:60–66`).
Freeze membership, invites, transfers, provisioning, directory sync and ordinary
SSO login. Revoke SCIM tokens, invalidate login attempts, retain domain claims
until purge and respect approved mapping detach procedures
(`packages/auth/src/scim-tokens.ts:211–237`,
`apps/server/src/routes/scim-team-mappings.ts:129–140`,
`docs/data-model.md:1228–1260`). Require unlink before accepting deletion where
needed. Purge mappings, team admission records, provider secrets, links and claims
with the team. Hold the current slug through pending, release at successful purge
under the folded slug lock. Existing rename holds expire on their original
90-day clock, without redirecting old links or transferring access
(`packages/db/migrations/0194_team_slug_reservations.sql:60–88`).

**S1 · Both scopes.** Return ordinary unavailable responses for public pages,
embeds, logos, polls, routing forms and booking links. Disable event types,
workflows, reminders, waitlists, webhooks and retries. For team deletion clean up only
team events, preserving members' connections. On account deletion stop sync and disconnect
the user's calendars and conferences (`packages/db/migrations/0002_scheduling.sql:21–23`,
`packages/db/migrations/0022_zoom_connections.sql:3–5`). Pin cleanup targets first.
Isolate departing users’ credentials for bounded cleanup only, then destroy
them even on failure. Report
unresolved external copies honestly (`packages/db/migrations/0204_departure_handoff_calendar_cleanup.sql:1–15`,
`apps/site/src/pages/privacy.astro:424–437,621–622,722–725`).
Check the barrier on reads, at write commit and immediately before dispatch,
including leased jobs. Invalidate old generations on recovery. Drain in-flight
sends where possible. Already delivered copies cannot be recalled. Filter by
subject, never unschedule a shared queue (`packages/jobs/src/index.ts:452–474`,
`docs/data-model.md:1138–1146,1457–1470,2324–2335`).

**S2 · Meetings.** At T freeze the affected set. Cancel future locally managed
personal bookings, every future team booking for a deleted team, and surviving
team meetings still requiring the departing host. Respect completed handoffs.
Leave unrelated seats and reassigned meetings intact. Process each occurrence
and seat under existing locks. Do not cancel past or started meetings. For imports,
remove local copies in scope and direct hosts to the source system. Expire unpaid
holds, reconcile uncertain payments separately and record required refunds once.
Never bypass payment verification or promise a successful refund.

Use the cancellation transaction in `packages/scheduling/src/bookings.ts:1300–1319,1343–1420,3346–3377`
with mandatory outbox delivery. Send each affected invitee and guest a private
cancellation with calendar update where applicable, without disclosing deletion.
Deduplicate by booking, transition and recipient. Respect suppression, surface
failed delivery and retry transient errors before D_purge. Complete committed
cancellation intents even after recovery. A matching attendee email alone grants
no authority to cancel another host's meeting.

## What survives?

| Row | Purge decision | Baseline evidence |
| --- | --- | --- |
| P2 · Owned data | Delete profile, auth identities, memberships, personal or deleted team configuration, logo bytes and caches, scheduling data, bookings and attendees, answers, messages, tokens, provider state, exports, payloads and job copies. Remove indirect copies in snapshots, receipts and logs too. | `packages/db/migrations/0001_auth.sql:9–19`, `packages/db/migrations/0063_organization_branding.sql:1–15`, `docs/data-model.md:2480,2924,2954–2977` |
| P3 · Other controllers | Keep other hosts' attendee records under their control. Unlink account references and route invitee erasure requests to the host. In surviving teams replace departed host identity and display snapshots with a non-linkable “Deleted host” marker. Preserve the missing-host restriction through a dedicated migration path. Keep team admission records until that team is deleted. | `apps/site/src/pages/privacy.astro:666–671,699–700`, `packages/db/migrations/0002_scheduling.sql:200–229,251–254,288–296`, `packages/db/migrations/0019_required_booking_hosts.sql:1–21` |
| P4 · Money | Detach restrictive booking references before deletion. Keep isolated amount, currency, provider and deduplication IDs, dates and status for unresolved settlement or mandatory accounting only. No booking content. Record basis and expiry, erase upon resolution or legal expiry. Escalate unresolved cases before D_purge. Reconciliation alone cannot extend personal data retention. | `packages/db/migrations/0124_payment_checkout_attempts.sql:3–16`, `packages/db/migrations/0190_payment_refund_obligations.sql:1–24`, `docs/data-model.md:2677–2694` |
| P5 · Abuse prevention | Preserve suppression across re-registration using a keyed normalized mailbox digest and reason in place of plaintext, restricted to suppression checks. Treat digests as pseudonymous. Preserve replay protection and existing shorter send-limit expiry. | `packages/db/migrations/0211_mail_feedback.sql:9–28`, `apps/site/src/pages/privacy.astro:707–709`, `docs/data-model.md:2881–2888` |
| P6 · Audit | Add a privileged erasure path for historical actor, target, identifier and detail fields, preserving anonymous facts under existing retention including the 30-day floor. Keep lifecycle events for request, cancel, claim, failure and completion with random receipt, scope kind, action, time, actor class, counts and bounded outcome only. Destroy subject mappings. No names, mailbox hashes, raw IDs, IPs or free text. | `docs/audit-log.md:390–393,477–506`, `packages/db/migrations/0194_team_slug_reservations.sql:95–98` |

**P7 · Deadline and recovery.** Scan for pending requests from D_cancel.
Claim under A2 and P1 with skip-locked leases. Fence retries by generation and
lease. Persist phase and primary-key cursor with each bounded child-first batch.
Remove organization and user roots last. Deduplicate external effects. Retry
crashes and expired leases. Check for residual data before marking completion.
Alert on stalls or residue and independently alert at T + 720 h for every
uncancelled request still incomplete, including unclaimed work. Keep retrying.

Keep the existing database backup rotation (Cloud retains seven daily and four
weekly copies). Verify that every affected copy expires within 30 further days
of live deletion, no later than T + 60 days. Verify purge timing, actual copy ages
and restore replay on both deployment types before enabling deletion. Keep a restricted restore-exclusion
list outside the backups until the last affected copy expires. Replay it against
restored data and queues before reopening any service or restarting workers.

**O1 · Emergency operations.** Ship the same local operator CLI for both modes.
Allow inspection by receipt, dry-run counts, retry and resume. One operator may
initiate or cancel only for verified lockout cases through the same service with
equivalent identity and ownership checks. For every write require the operator
to type the exact target slug (personal organization slug for an account) or
request receipt. Reject mismatches. Audit all operator actions per P6
without recording typed slugs. No early purge,
deadline override, direct SQL, secret output or changes to feature switches.

## Implementation cards and release checks

The original implementation plan below records the scope of each acceptance check.

| Card | Required rows and suggested work splits | Reserved migration |
| --- | --- | --- |
| Account deletion | A1–A3, P1, S1–S2. Start with lifecycle and proof (stale proof, concurrent exits), then access barriers (offline grants, cross-team isolation), then shared meeting cleanup and recovery. | 0215 shared lifecycle, barriers and work intents |
| Team deletion | T1–T2, A2, P1, S1–S2. Separate confirmation and linked ownership checks (demotion, both cancellation orders, multiple teams) from SCIM/SSO isolation, then member notices, meeting cleanup and slug reuse. | 0216 team dependencies and recovery bindings |
| Purge job and operator CLI | P1–P7, O1, S1–S2, T2. Split lease and checkpoint handling (672 h race, crashes, 720 h alert), data removal and residual scans, financial/audit/suppression retention, restore replay and expiry checks, then CLI target checks and audit. | 0217 retention constraints and purge checkpoints |
| UI, docs and acceptance | All rows. Build English and zh-CN account and team flows separately. Test both deployments end to end for blocked transfer, irreversible effects, linked cancellation, both deadlines and provider failures. Then align privacy, terms, backup runbook and operator guidance before release. | None |

Migrations 0215–0217 supply the lifecycle, ownership and purge records. Applying
them does not enable deletion. Keep entry points off until all release checks pass.
