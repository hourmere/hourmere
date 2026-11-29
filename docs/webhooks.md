# Booking webhooks

The [published booking webhook guide](../apps/site/src/content/docs/docs/webhooks.md)
covers endpoint management, event payloads, verifier setup, retries and retention.

Hourmere sends `Webhook-Signature` as a list of comma-separated `v1=<digest>` entries.
Each digest is the lowercase hexadecimal HMAC-SHA256 of the Unix-second timestamp, a
literal period and the exact request body, keyed by the full UTF-8 signing secret.
Senders normally emit one entry. During rotation grace, they emit the current key's
signature followed by the previous key's signature.

Receivers verify the timestamp with their existing tolerance and accept any valid
entry for a configured secret. See the [signing-secret rotation protocol](webhook-rotation.md)
for the API, expiry boundary and receiver migration steps.
