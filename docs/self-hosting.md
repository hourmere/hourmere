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
