# Offline booking certificate cleanup

Use this procedure only with the bundled Caddy 2.11 file store, one production
Let's Encrypt certificate per customer name and a separate certificate for the
main site. It also works with custom serving switched off. Keep operator zones,
`PUBLIC_URL` and `CUSTOM_DOMAINS_HELD_NAMES` current in the maintenance environment.
Other storage layouts and multiple independent stores require a separate verified
procedure. Never mark cleanup complete from a partial inventory.

## Schedule maintenance

After [retirement](custom-domains.md#downgrade-removal-and-abuse), schedule a
pass when the redirect window closes (at most 24 hours) and another after seven
days of quarantine. For deletion, DNS loss or abuse, suspend service first and
evict promptly. Check for pending work from a private database console using
aggregate counts only.

```sql
SELECT state,
       count(*) AS names,
       count(*) FILTER (WHERE cleanup_completed_at IS NULL) AS without_receipt,
       count(*) FILTER (WHERE quarantine_until <= statement_timestamp()) AS quarantine_elapsed
FROM booking_domains
WHERE state IN ('suspended', 'retiring')
GROUP BY state;
```

## Drain, inspect and reconcile

1. Drain public traffic. Stop **all** proxies, workers, web processes and other
   storage writers sharing the deployment. This evicts the in-memory certificate
   cache and prevents late writes during inspection. Keep the database running.
   Establish exclusive access to the correct production store. Confirm the proxy
   image, issuer, main hostname, database and encrypted backup before proceeding.
   The command relies on this operator check. It cannot detect a running proxy on
   another machine.
2. In the original Compose project, use a private interactive terminal. Look up
   the existing named volume from the stopped proxy and verify its identity.
   Mount it only in the one-off maintenance container. Caddy's keys can require
   root there. Leave the regular app and worker mounts unchanged.

   ```sh
   proxy=$(docker compose ps --all --quiet proxy)
   volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$proxy")
   test -n "$volume" &&
     docker compose run --rm --no-deps --user 0:0 -v "$volume:/data:ro" app \
       node apps/server/src/booking-domain-cleanup.ts dry-run
   ```

3. Review aggregate counts. `inspected` counts eligible names, `certificates`
   counts matching file sets, `receipts` counts new cleanup records, `released`
   counts names leaving quarantine and `refused` counts unsafe or stale work.
   The preview writes nothing. With exclusive access still in effect, run the
   following and confirm by typing `offline`.

   ```sh
   test -n "$volume" &&
     docker compose run --rm --no-deps --user 0:0 -v "$volume:/data" app \
       node apps/server/src/booking-domain-cleanup.ts offline
   ```

4. A nonzero exit means incomplete work. Keep affected traffic drained, check
   the store and the database, correct the cause and repeat both passes. Each
   name commits separately. On success, restart the selected services with
   `./scripts/compose-up.sh -d --wait`. Before restoring traffic verify the
   retired SNI fails a cold handshake and check main health and the certificate
   and booking page of a neighboring active name. Preserve the ACME account,
   encrypted backups and retention schedule. Handle revocation separately.

The command checks the [CertMagic file layout](https://github.com/caddyserver/certmagic/blob/v0.25.2/storage.go)
and requires the main certificate in the inventory. It rejects unexpected files,
links, ambiguous keys, shared SANs and other issuers for the target. The database
lock pins the exact claim, owner (or detached hold), hostname, generation and
revision before any unlink. Only that host's key, metadata and leaf chain are
removed. A retry can finish an interrupted removal. Suspensions and deletion
barriers retain their reservations. Retiring names are checked again for late
orders before release, even with a prior receipt. Release requires completed
cleanup, elapsed quarantine and no operator hold. Keep the name held if any
issuer, volume, backup or ownership evidence is uncertain.

## 中文操作要点

仅适用于随附的 Caddy 2.11 文件存储及每个客户域名独立签发的证书。请在跳转窗口结束后
清理一次，隔离满七天后再次核对。删除、DNS 失效或滥用时先暂停服务并尽快清理。
先排空流量，停止所有代理和写入进程，保持数据库运行。确认数据卷、主站、备份及
运营方保留名单无误后，在私密终端按上面的步骤先执行 `dry-run`，再执行 `offline`。
遇到共享证书、异常目录或非零退出码时，保持相关流量关闭，查明原因后重试。
完成后重启服务，确认旧域名冷启动握手失败，主站与相邻域名访问正常。
请勿删除数据卷、其他域名的证书或 ACME 账户。
