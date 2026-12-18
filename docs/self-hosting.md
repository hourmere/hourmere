# Self-hosting Hourmere

The [self-hosting guide](https://hourmere.com/docs/self-hosting) covers installing,
upgrading and operating Hourmere. For transactional mail sent through ZeptoMail, use
the [Zoho CPaaS email feedback setup](https://hourmere.com/docs/self-hosting#zoho-cpaas-email-feedback).
It covers `MAIL_WEBHOOK_SECRET`, the `/api/mail/zeptomail/events` webhook and the console
settings. The [operator troubleshooting guide](https://hourmere.com/docs/troubleshooting#manage-suppressed-email-addresses)
covers listing and removing suppressed addresses.

Before a rolling upgrade across migration 0214, disable calendar reply ingress on all
instances until every app and worker is upgraded. See the
[calendar reply upgrade steps](https://hourmere.com/docs/self-hosting#disable-calendar-reply-ingress-for-migration-0214).

The bundled Caddy proxy defaults to `app:3000`. If the proxy shares a Docker network
with another Hourmere stack, set `APP_UPSTREAM` in `.env` to the intended app's Docker
hostname and port. Choose a hostname unique across every network the proxy joins, then
apply the change with `./scripts/compose-up.sh -d --wait`.

## Replay deletion exclusions

**Keep the site, ingress and all job runners offline.** If deletion has ever been
enabled, verify the current exclusion inventory independently of the restored
dump. A backup taken before a request can contain both the account and queued
work. Restore PostgreSQL and its pg-boss queues together. Never replace the
inventory with one from the date of the backup.

Before rollout, provision a durable shared directory outside database backups
and deployment checkouts. Restrict it to the service UID (mode 0700). Mount
the same directory read-write on each worker and the offline recovery container
using a private Compose overlay. Set `DELETION_EXCLUSION_DIRECTORY` to its
absolute container path. Include the overlay again after restoring Compose
settings. The filesystem must support hard links and durable file and directory
sync. Each encrypted `.excluded` file has a private receipt as its name. Protect
the directory, its separate disaster-recovery replica and the receipt inventory.
Keep the original `BETTER_AUTH_SECRET` and `PUBLIC_URL` available for replay.
Verify key and inventory recovery before any secret rotation.

Compare the files with the independently secured list of issued exclusions.
Investigate any discrepancy, unreadable entry or unexpected empty inventory
before proceeding. With entries present, use a reviewed server image containing
migration 0217 or later and the deployment's deletion-enabled configuration.
Build the restore image first if using source. Run only these one-off commands
in a private terminal against the isolated restore.

```sh
docker compose run --rm --no-deps app npm run db:migrate
docker compose run --rm --no-deps app node apps/server/src/deletion-replay-cli.ts
```

Enter each exact receipt at the hidden prompt. The command checks the whole
selection before applying it, processes teams first and rechecks the restored
data and queues without sending mail. Require exit 0 and a verified count equal
to the inventory. If a restored lease is still live, wait for expiry and retry.
On any failure keep services offline. Resolve missing keys, recover a consistent
snapshot or follow approved ownership and SCIM detach procedures before retrying.
Never edit request clocks or force completion. Check remaining payment obligations
and provider outcomes separately before reopening. Replayed cancellations can
reconstruct a refund with a different provider key. The command places affected
requested refunds in the failed state for manual reconciliation. Verify the
merchant, original charge and refund history before any further payment action.
Replay is safe to repeat.

For a Cloud restore, also follow [Restore Cloud template safety](deletion-operator.md#restore-cloud-template-safety)
with the Cloud profile and migration 0222 or later.

Keep the existing rotation (seven daily and four weekly copies on Cloud).
Inventory actual dump, snapshot, replica, archive and point-in-time recovery
ages. Confirm each affected copy expires within 720 hours of live completion
and no later than 1,440 hours after the original request. Escalate any overrun.
Only after verifying the last affected copy is gone, remove that receipt's
exclusion from the restricted inventory and replicas. Verify these ages, live
purge timing and an offline restore drill on Cloud and self-hosted deployments
before enabling deletion. Keep the feature off until acceptance is complete.

See [emergency deletion operations](deletion-operator.md) for inspection, retry and lockout recovery.
