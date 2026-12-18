# Hourmere Cloud v1 deployment

Use the same trusted runtime settings on every web process and worker. Keep public
traffic off until migrations and the organization checks below are complete.
Self-hosted installations can leave `HOURMERE_DEPLOYMENT` unset, empty or
`self-hosted`. They ignore `CLOUD_DEFAULT_PLAN` and retain their own signup and
feature settings.

## Cloud startup checks

| Setting | Cloud value | Purpose |
| --- | --- | --- |
| `HOURMERE_DEPLOYMENT` | `cloud` | Select the Cloud profile explicitly. |
| `CLOUD_DEFAULT_PLAN` | Required, one of `free`, `pro`, `team` | Operator selection for all new personal and team spaces. There is no fallback. |
| `SIGNUP` | `open` | Allow public registration. |
| `SIGNUP_ALLOWED_DOMAINS` | Empty | No domain restriction. |
| `WEBHOOK_PRIVATE_TARGETS`, `SSO_PRIVATE_TARGETS`, `CALDAV_PRIVATE_TARGETS` | All empty | Keep private network exceptions disabled. |
| `PAID_BOOKINGS_ENABLED` | `false` | No paid bookings. Leave Stripe settings unset. |
| `SMS_PROVIDER` | Empty | Leave Twilio credentials, senders and SMS hash key unset, including file inputs. |
| `CUSTOM_ROLES_ENABLED` | Unset or `false` | A mistaken opt-in is rejected. This variable cannot enable custom roles. |
| `FOLLOW_UP_HOST_NOTES_ENABLED` | Explicitly `false` | The self-hosted default allows notes. |
| `CLOUD_WORKFLOW_TEMPLATES_ENABLED` | Leave unset, empty or `false` | Only literal `true` opts into the protected workflow mail pilot. Other values fail Cloud startup. |
| `CALENDAR_REPLIES_ENABLED`, `CALENDAR_REPLY_RSVP_TRUE` | Both `false` | Keep reply ingress and RSVP requests off until the hourmere.app receive path passes acceptance and the startup checks are revised. Leave ingress settings unset. |

Empty means unset or the empty string. Startup also requires the database master
switch `custom_role_master_policy.enabled` to be false and rejects the in-process
`customRolesEnabled` test option. Custom role management and renewal stay disabled.

On every Cloud plan, workers omit reschedule-request notes and cancellation
reasons from both plain-text and HTML email to bookers and guests, regardless
of template settings. This applies at dispatch, including queued and retried
mail, replacement requests, individual occurrences, series cancellations,
team bulk cancellations and departure handoffs. The actions, stored details,
authorized in-app views, host copies, meeting times, calendar updates and
recipient rules stay the same. Self-hosted mail is unchanged.

## Workflow template editor

Stop old writers and workers. Apply migration `0222` with both host text switches
off. The migration creates no pilot approvals. Keep the editor off in production
pending [sender and abuse-control acceptance](host-text-safety.md). For isolated
testing use the same setting on `web`, `worker` and `all`. The editor requires
workflows, explicit Pro or Team assignment, both effective features and a private
`host_mail_scopes` organization entry with `pilot_approved` set. A global or
organization suspension takes precedence. There is no tenant control for this
approval. A plan assignment or an upgrade cannot grant approval by itself.

Check discovery as an authorized member and preview a booker-only draft.
For isolated tests on every role, use policy version `CLOUD_HOST_MAIL_POLICY_VERSION=1`,
a canonical HTTPS `PUBLIC_URL`, working core mail and `MAIL_WEBHOOK_SECRET`.
Keep all three mail caps positive with `MAIL_MAX_PER_HOUR` at least five.
Configure `CLOUD_HOST_MAIL_SMTP_URL` with separate authenticated SMTP credentials
and no query options, `CLOUD_HOST_MAIL_FROM` as a single bare mailbox on a separate
sending subdomain, and `CLOUD_HOST_MAIL_AGENT_ID` as the dedicated provider agent ID.
The display name is fixed to Hourmere. These checks cannot prove provider isolation,
alignment or signed feedback correlation. Keep production off until those checks,
automatic stops and operator recovery pass. Route the private `ERROR host-mail report`
alert to on-call. The journal ID identifies the case without exposing the mailbox.

Keep `FOLLOW_UP_HOST_NOTES_ENABLED=false`. Before rollback suspend globally, then
turn the pilot off on every role and recreate them together. Keep the stable
`BETTER_AUTH_SECRET` used for purpose-separated keys, and continue serving
`/booking/host-mail/stop` and `/booking/host-mail/report` on the canonical origin.
Pass Fetch Metadata headers through the proxy. No capability belongs in the query
string. The installation key check refuses rotation while Cloud blocks, charges
or booking counts remain. Preserve safety state, blocks and
usage. On restore, follow [the Cloud reconciliation steps](deletion-operator.md#restore-cloud-template-safety)
before reopening traffic. Self-hosted installations ignore the Cloud switch.

## Production environment

Set `PUBLIC_URL=https://hourmere.app`, `HOSTED_SIGNUP_URL=https://hourmere.app/sign-in`,
`PRIVACY_POLICY_URL=https://hourmere.com/privacy` and
`TERMS_URL=https://hourmere.com/terms`. Serve the application at the HTTPS root.
Set `TRUSTED_PROXIES` to the actual trusted ingress addresses only. Choose
`HOURMERE_ROLE=all` or run both `web` and `worker` roles.

Supply `DATABASE_URL` for the Cloud database, a stable random `BETTER_AUTH_SECRET`
and working `SMTP_URL` and `MAIL_FROM` through private deployment configuration.
Without SMTP, sign-in links go to the server log. Verify delivery before opening
signup. Keep encryption keys for any configured integrations stable and backed up.
These are operator checks in addition to startup validation.

## Provision and verify before exposure

Apply application and job migrations first (`npm run db:migrate` in the trusted
environment for manual migration with `AUTO_MIGRATE=false`). Migration `0218`
provides the entitlement tables. With automatic migration, let startup finish
behind a closed ingress. Stop older writers before checking existing organizations.

New spaces receive the selected plan with empty overrides and revision 1. The
organization, plan and history entry commit together. History records actor
`system` and reason `CLOUD_DEFAULT_PLAN`. Changing the default leaves existing
spaces untouched. A missing or cleared plan is unassigned, never implicitly Free.

After migration `0219`, assigned spaces use [organization embed controls](entitlements.md#website-embed-controls).
New spaces start with no approved website origins. Before switching existing spaces
to a plan, review their embeds and arrange for an owner or admin to approve the
required origins within `EMBED_ALLOWED_ORIGINS` and any operator restrictions.

Inventory every existing personal and team UUID in the Cloud database. To find
spaces needing assignment, use this read-only query in the private operator session.

```sql
SELECT o.id
FROM auth.organization AS o
LEFT JOIN organization_entitlements AS e ON e.organization_id = o.id
WHERE e.plan IS NULL;
```

For each unassigned space, use the [operator CLI](entitlements.md#operator-commands)
from the repository root with the Cloud environment. Replace the example UUID,
plan, revision, actor and reason. Read the current `policy.revision` from `show`
before writing. Use zero only for a missing row. Review the preview first.

```sh
cli=apps/server/src/entitlements-cli.ts
org=00000000-0000-4000-8000-000000000001
node "$cli" show "$org"
node "$cli" diff set "$org" --plan free --overrides '{}'
node "$cli" set "$org" --plan free --overrides '{}' \
  --expected-revision 0 --actor ops-17 --reason cloud-launch
node "$cli" show "$org"
```

Keep output private. On a revision conflict, read and review again. A `set`
replaces overrides. Preserve existing assignments and restrictions unless a change
is intended. Verify the selected plans and rerun the query. **Open traffic only
when it returns no rows.** Startup does not backfill existing organizations.

## Deletion and backup readiness

Keep `ACCOUNT_DELETION_ENABLED` off until approval. Follow the
[operator checks](deletion-operator.md#verify-backup-expiry-and-restore) with the Cloud
profile, including the seven daily and four weekly copies. Validate the exclusion mount
and both minute schedules on every worker deployment. For any restore after activation,
[replay current exclusions](self-hosting.md#replay-deletion-exclusions) on the isolated
database and queues before starting the web service or workers.

## Organization limits and later work

Cloud requests and workers enforce [organization limits](entitlements.md#enforcement-and-downgrade).
API keys and MCP OAuth consents share a request budget per organization and UTC minute.
Billing, customer custom domains, offsite backup and monitoring remain separate work.
