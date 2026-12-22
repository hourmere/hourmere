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

Before [migration 0223](calendar-replies.md#enablement-and-migration-0223), pause
forwarding, drain pending replies and stop every old web and worker process. New workers
discard queued mail without a current enablement generation. Restart all roles with the same settings.

The bundled Caddy proxy defaults to `app:3000`. If the proxy shares a Docker network
with another Hourmere stack, set `APP_UPSTREAM` in `.env` to the intended app's Docker
hostname and port. Choose a hostname unique across every network the proxy joins, then
apply the change with `./scripts/compose-up.sh -d --wait`.

## Custom booking domains

Keep `CUSTOM_DOMAINS_ENABLED=false` until the operator has rehearsed and
explicitly approved the rollout. The [operator guide](https://hourmere.com/docs/self-hosting#custom-booking-domains)
covers the isolated canary, DNS target, Caddy on-demand TLS, quotas,
breakers, alert routing and [rollback to main](https://hourmere.com/docs/self-hosting#roll-back-to-main-only).
Use the [setup guide](https://hourmere.com/docs/custom-domain-setup) for the owner's DNS records. The optional
`docker-compose.custom-domains.yml` requires the bundled HTTPS proxy on a dedicated
ingress network. Only HAProxy exposes TCP 80/443. Keep Caddy and the approval
listener private. Save `Caddyfile`, `Caddyfile.custom-domains` and
`haproxy.custom-domains.cfg` along with the encrypted Caddy state. Follow the
[offline cleanup procedure](custom-domain-cleanup.md) for retired certificates.
It requires downtime for the entire deployment, **including main**.
On restore, keep all listeners and workers offline, reconcile and replay the
current exclusions below and [invalidate restored approvals](https://hourmere.com/docs/self-hosting#restore-domain-state-before-startup)
even when there are no exclusions. Restore current operator holds separately.
Restart main only, then require fresh ownership proof before serving any alias.

完成隔离演练且运维方明确批准前，请保持 `CUSTOM_DOMAINS_ENABLED=false`。
[自托管运维指南](https://hourmere.com/docs/self-hosting#自定义预约域名运维)涵盖入口 DNS、
按需签发、配额、熔断、告警及回退。用户请参阅[域名连接指南](https://hourmere.com/docs/custom-domain-setup)。
按说明追加
`docker-compose.custom-domains.yml`，为内置 HTTPS 代理保留独立入口网络，
仅由 HAProxy 开放 TCP 80/443。禁止公开审批端口和 Caddy。备份两个 Caddy 配置文件、
`haproxy.custom-domains.cfg` 及加密的证书和密钥。退役后按[离线清理流程](custom-domain-cleanup.md)操作。
清理期间整个实例（包括主站）必须停机。恢复时保持所有入口和任务进程离线，单独恢复最新封锁名单，
核对并重放下方的删除排除清单，即使清单为空也要[作废旧审批](https://hourmere.com/docs/self-hosting#restore-domain-state-before-startup)。
先只启动主站，重新验证所有权后才可提供域名服务。

## Replay deletion exclusions

**Keep the site, ingress and all job runners offline.** If deletion has ever been
enabled, verify the current exclusion inventory independently of the restored
dump. A backup taken before a request can contain both the account and queued
work. Restore PostgreSQL and its pg-boss queues together. Never replace the
inventory with one from the date of the backup. Reconcile requests and
cancellations since the snapshot separately. Pending requests may have no
exclusion yet. Keep services offline if any change is unaccounted for.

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
For a drill, use a private copy of the current inventory. Mount it read-write
on `app` as well as any separate `worker`. The one-off replay runs as `app`
even when that service normally only serves the web UI. Keep the original
`PUBLIC_URL` for replay and choose a free host `PORT` in plain mode.

From the isolated checkout, use a private terminal with no exported deployment
settings overriding its `.env`. For source installs, run
`unset COMPOSE_FILE COMPOSE_PROJECT_NAME APP_IMAGE && docker compose build app`
first. Check that only the database and isolated test infrastructure are
running. Stop if the build, migration or replay fails.

```sh
unset COMPOSE_FILE COMPOSE_PROJECT_NAME APP_IMAGE &&
docker compose run --rm --no-deps app npm run db:migrate &&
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

Repeat replay before restarting services. Require the same verified count
and check that deleted accounts, teams, bookings and their queued jobs are
absent. In a drill, keep an unrelated booking and a due notification as a
control. After the checks pass, start the isolated services and confirm that
only the control reaches the test inbox.

A pre-request dump has no record of later cancellation deliveries. Replay
reconstructs the cancellations without sending mail. `inspect` can count
these unconfirmed deliveries in `failedCancellationNotices`. Check the
original delivery records before considering any resend.

中文：恢复时保持网站、入口和所有任务进程离线。演练使用最新排除清单的私有副本，
与独立保存的回执逐项核对。待处理的请求可能还没有排除记录，须另行核对备份后
的所有请求和撤销操作。无法核实时保持离线。将目录以读写方式挂载到 `app` 和独立的
`worker`，重放命令使用 `app`。保留原来的密钥和 `PUBLIC_URL`，非代理模式另选
空闲的宿主机端口。在隔离目录中确认 shell 环境没有覆盖恢复项目的 `.env`。
源码部署先清除`COMPOSE_FILE`、`COMPOSE_PROJECT_NAME` 和 `APP_IMAGE`，再运行 `docker compose build app`。
迁移成功后才可重放，在隐藏提示中逐个输入完整回执。任一步骤失败均不得启动服务。

重放两次，确认两次退出码均为 0，核验数量均与清单相符，已删除的账户、团队、
预约及关联任务均不存在。演练时保留一笔无关预约和已到期的通知，启动隔离服务后
确认测试邮箱只收到对照邮件。删除请求前的备份缺少后续投递记录，重放只重建取消
操作，不发邮件。`failedCancellationNotices` 可能包含这些无法确认的投递，
请先核对原始投递记录，避免重复发送。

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
