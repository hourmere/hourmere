# Emergency deletion operations

Use a private, interactive terminal on the Hourmere server for both Cloud and
self-hosted installations. Restrict access to authorized operators. Use the
server's normal environment and database, with its existing queues and schema.
The [deletion contract](account-deletion.md) and rollout checks apply.
`ACCOUNT_DELETION_ENABLED` defaults to off. These commands cannot enable it.

For an isolated rehearsal, apply migrations, set the switch to `true` on web and
worker processes together and route mail to a test inbox. Provision the private
[exclusion directory](self-hosting.md#replay-deletion-exclusions) first. Exercise the
[browser flow](https://hourmere.com/docs/account-deletion) before testing recovery.
Turning the switch off stops cancellation, purge and deadline checks without
lifting suspensions or extending deadlines. Never use it to pause a live request.

Run `node apps/server/src/deletion-operator-cli.ts inspect` inside the server
container, or `npm run --silent deletion -- inspect` from a source installation.
Replace `inspect` with one action below. Inputs are hidden. Keep receipts private.
Never put case evidence, mailboxes, slugs, receipts or credentials in shell arguments,
output captures or incident logs.
All three terminal streams must be interactive. Exit 1 indicates refusal or
unavailability. Exit 0 on a retry means the scanner may proceed. Only `purged`
on inspection confirms that the live residual check passed.

| Action | Procedure |
| --- | --- |
| `inspect` | Enter the receipt. Read the state, request time, both UTC deadlines and external-copy and delivery counts. |
| `dry-run` | Enter the receipt. Check the estimate of remaining work. The operation writes an audit event and leaves the subject untouched. |
| `retry` or `resume` | After correcting a failure, enter the receipt twice. Both clear the retry delay so the scanner can continue from its checkpoint. A live lease, recovery or a request before the cancellation cutoff prevents this. Use `inspect` to verify eventual completion. |
| `initiate-account` | Enter the exact personal organization slug and the verified holder's mailbox. |
| `initiate-team` | Enter the exact current team slug and the verified owner's mailbox. Review the counts of members, bookings and integrations. |
| `cancel` | Enter the receipt and the verified holder's or eligible owner's mailbox. Cancellation must commit before the 672-hour cutoff. |

## Lockout verification

One authorized operator may initiate or cancel deletion **only** after verifying
the lockout, identity, exact scope and explicit consent to this action through
the instance's trusted recovery process. A claimed address or receipt alone
is insufficient. Verify against an independently established contact or
recovery record, including the organization's recovery authority for enforced SSO.
If verification fails or there is any doubt, stop. Use normal browser recovery when available.

Review the preview with the holder. Explain the export option, loss of access,
meeting cancellations, refund obligations, both deadlines and what recovery
cannot undo. Type `verified-lockout` to attest that the checks succeeded, then
retype the exact slug or receipt. The approval expires in ten minutes and works
once. If the preview changes, start over and obtain consent again.

The service rechecks the verified account, membership, current ownership, recovery
enrollment for enforced SSO, dependencies and deadlines under lock. An admin
cannot substitute for an owner. Team recovery also requires the original owner
membership. Cancellation of an account leaves team requests in place. The normal private notices deliver the receipt. The CLI displays the committed
UTC deadlines and never echoes a receipt.
A refusal can mean a stale preview, insufficient authority or an unavailable
database or queue. Check status before repeating an operation. Never edit the
database directly, force a claim or move a deadline.

The anonymous audit records the actor class, action, time, scope, random receipt,
bounded outcome and counts. A refusal without a known receipt gets a fresh
random audit receipt. Keep verification evidence in the restricted support
process, outside the deletion audit. For restored backups, follow the restore
runbook before starting any service or queue worker.

## Monitor the workers

Route the server's existing one-line worker error stream to the operator on call.
Watch for `ERROR deletion-purge` with a bounded reason and a short correlation
tag. The tag is the first 16 hex characters of SHA-256 of the private receipt.
Match it only inside the restricted inventory. Monitor `deletion-purge-v1` and
`deletion-deadlines-v1` independently. Each runs every minute. Alert externally
on missed runs, scanner errors or an unavailable worker. A stopped deadline
worker cannot report its own outage.

| Reason | Operator response |
| --- | --- |
| `failed` | Check database and queue health, available space, service UID and exclusion mount permissions. Repair the cause, then inspect and resume if needed. |
| `residue` | The final checks found data still in scope. The worker restarts the scan from the outbox. Investigate recurring failures immediately and keep the barrier in place. |
| `stalled` | No progress for 15 minutes since eligibility or the last checkpoint. Check locks, ownership dependencies and job delivery. A crashed worker's lease expires after two minutes without renewal. |
| `settlement` | Escalate to the payment operator before the live deadline. Verify the original charge and provider refund history. Follow [payment retention](payments.md) and never issue a second refund based on this alert. |
| `overdue` | Open an incident at 720 elapsed hours even for an unclaimed or locked request, or if a late retry succeeds. Keep retrying without moving either deadline. |

After completion, inspect unresolved external copies and failed cancellation
deliveries separately. A successful live purge cannot verify third-party deletion.

## Verify backup expiry and restore

Repeat these checks separately for Cloud and each self-hosted installation
before enabling deletion. Record UTC times, measured ages, counts and outcomes
in a restricted drill record. Use synthetic accounts and isolate outbound traffic.

1. Inventory every recoverable database and queue copy, including archives,
   snapshots, replicas and point-in-time recovery. Keep Cloud's seven daily
   and four weekly copies. Check the self-host's actual schedule, including
   manually retained upgrade dumps. Verify expiry during missed backups as well.
   Copy counts alone do not establish an upper bound on age.
2. Record the request time T, both deadlines and the observed live completion C.
   Require C before T + 720 hours. Every affected copy must be unrecoverable
   by the earlier of **C + 720 hours** and **T + 1,440 hours**. Check actual
   expiry in each storage tier. Escalate any unverified or missed bound and
   withhold rollout.
3. The scanner publishes an encrypted exclusion before its first destructive
   batch. Protect this inventory separately from backups. Reconcile every
   issued exclusion with the recovery replica. A pre-request backup can also
   lose still-pending requests that have no exclusion yet. Account for all
   changes since the snapshot, including cancellations, before reopening.
   If any request cannot be reconciled, keep services offline.
4. Restore a pre-request copy with queued work into isolation. Follow
   [replay deletion exclusions](self-hosting.md#replay-deletion-exclusions)
   before starting any listener or worker. For a source install with the
   original private environment and the isolated database selected, run
   `npm run db:migrate` followed on success by `npm run --silent deletion:replay`.
   Require a successful exit, a verified count matching the independent
   inventory, no restored subject or queued dispatch and no duplicate sends.
   Repeat replay to check idempotence. Check provider and payment outcomes
   before admitting traffic. Retire each exclusion and its replicas only
   after the last affected copy has verifiably expired.

## Restore Cloud template safety

Use the original `HOURMERE_DEPLOYMENT=cloud` profile, apply migration 0222
and keep `CLOUD_WORKFLOW_TEMPLATES_ENABLED=false` during restore. After the
operator verifies the complete receipt inventory, replay suspends custom
workflow mail across the instance. It advances the safety generation and
records the transition in the restricted journal before processing any
exclusion. A failed purge leaves that stop in place. Repeating replay while
suspended preserves the generation. Self-hosted replay skips this step.

Account purge invalidates approvals involving the account in surviving
teams. Their mailbox blocks and booking counts remain. Organization purge
removes that organization's controls, blocks and identity links. Keyed
charges continue to count until their usual limits expire.

The exclusion inventory cannot reconstruct blocks, reports, charges or
provider outcomes recorded after a snapshot. Keep custom mail stopped on
every restore, including restores without deletion exclusions. Reconcile
these records, suppressions and all stops against separately protected
current evidence. If any evidence is missing, keep the stop in place.
Restored activations must never authorize delivery. Explicit operator
release and fresh activation are required for future bookings. This release
only sends built-in Cloud workflow copy and offers no release command.
