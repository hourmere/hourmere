# Emergency deletion operations

Use a private, interactive terminal on the Hourmere server for both Cloud and
self-hosted installations. Restrict access to authorized operators. Use the
server's normal environment and database, with its existing queues and schema.
The [deletion contract](account-deletion.md) and rollout checks apply.
`ACCOUNT_DELETION_ENABLED` defaults to off. These commands cannot enable it.

Run `node apps/server/src/deletion-operator-cli.ts inspect` inside the server
container, or `npm run --silent deletion -- inspect` from a source installation.
Replace `inspect` with one action below. Inputs are hidden. Keep receipts private.
Never put case evidence, mailboxes, slugs, receipts or credentials in shell arguments,
output captures or incident logs.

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
Match it only inside the restricted inventory. Monitor the two minute schedules
`deletion-purge-v1` and `deletion-deadlines-v1` for missing runs as well.

Investigate failed batches, residual data and unresolved settlements immediately.
The separate deadline scan warns after 15 minutes without progress and alerts
for every incomplete request at or past 720 hours, even when unclaimed or locked.
Check the exclusion mount, queue health, ownership dependencies and original
payment records. Keep retrying without moving the deadline. An overdue alert
requires incident response even if a later retry succeeds. Follow the
[backup runbook](self-hosting.md#replay-deletion-exclusions) for restores.
