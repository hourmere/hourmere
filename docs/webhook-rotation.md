# Webhook signing-secret rotation

At rotation, Hourmere stores the former current secret as the previous secret, using
the same authenticated encryption and `WEBHOOK_ENCRYPTION_KEY`. During the grace
period, each attempt sends both signatures in one header.

```text
Webhook-Signature: v1=<new-digest>,v1=<previous-digest>
```

Each value uses the existing `v1` protocol. The input is the `Webhook-Timestamp`
value, a literal `.` and the original request body bytes. The key is the whole
UTF-8 signing secret including `whsec_`. The digest is lowercase hexadecimal
HMAC-SHA256. Receivers split the header on commas, trim optional whitespace, and
verify any entry with exactly 64 lowercase hex digits after `v1=`. Compare decoded
digests in constant time and accept if any entry matches a configured secret. Check
timestamp freshness with the unchanged receiver tolerance before processing the event.
For direct HTTP receivers the guide recommends five minutes.

## Rotate and end grace

| Action | REST under `/api/v1` | MCP | CLI |
|---|---|---|---|
| Rotate | `POST /webhooks/{id}/rotate-secret` | `rotate_webhook_secret` | `webhooks rotate-secret` |
| End grace early | `POST /webhooks/{id}/end-secret-grace` | `end_webhook_secret_grace` | `webhooks end-secret-grace` |

Rotate accepts an optional REST JSON body `{ "gracePeriodHours": 24 }` or MCP/CLI
input `{ id, gracePeriodHours? }`. The integer range is 1 through 168 hours, inclusive.
Omitting the duration uses 24 hours. The successful result is `{ secret, graceEndsAt }`,
with an ISO 8601 UTC grace deadline. The new secret is available once in this result.
Use a private CLI output file or explicit `--json` to direct the response to a secret
store. The previous secret is never returned. OpenAPI describes both REST operations.

End-grace takes the path ID in REST and `{ id }` in MCP and CLI. The REST response is
`204 No Content` and MCP and CLI return `{ "ended": true }`. Repeating the call on an
existing endpoint succeeds after grace has already ended. Both actions require the
existing webhook management permission and `full` API-key scope. Browser-session writes
require the opening `X-Expected-Organization-Id` context. See the
[API conventions](api-conventions.md) and [MCP guide](mcp.md#manage-booking-webhooks).

## Expiry and retries

Each attempt selects the live secrets under the same endpoint lock used for delivery.
At an attempt time equal to or after `graceEndsAt`, only the current secret signs.
The same rule applies to retries queued before rotation or expiry. Delivery ID, event
ID and body remain unchanged, with a fresh timestamp and signatures per attempt. An
attempt already in flight at expiry may finish using both signatures. Rotation and
explicit end wait for an in-flight attempt's endpoint lock.

An attempt that encounters expired grace deletes the previous encrypted secret. The
worker also sweeps expired secrets every minute so idle endpoints are cleared. If a
worker is stopped or a row is busy, deletion can wait until cleanup resumes. Expired
secrets stay ineligible for signing in the meantime. Rotating a second time retains
only the immediately previous secret. The oldest secret is dropped even if its grace
deadline was still in the future. Slack destinations continue to send unsigned requests.

The audit log records `webhook.secret_rotated`, `webhook.secret_grace_started` and
`webhook.secret_grace_ended`. The grace-ended event also covers superseding an active
grace period or deleting an endpoint that still has its previous secret. Audit records
and delivery history omit secrets and signatures.

## Migrate a receiver

1. Deploy the comma-separated verifier before rotating and confirm that it accepts
   the current single-signature header.
2. Rotate and copy the new key directly to the receiver's secret store. Keep the
   response out of application logs, shell transcripts and tool history.
3. Update the receiver and confirm a delivery verifies with the new key before the
   deadline. A receiver with a single configuration slot can change its key during
   grace. A fleet can switch instances one at a time.
4. Remove the previous key from the receiver once the switch is complete. Call end-grace
   if you want to remove it from Hourmere early.

Coordinate one rotation at a time. If the rotate response is lost, a fresh rotation
returns a usable key and drops any original secret that was two generations old.
Self-hosters should update all web and worker processes before their first rotation.

中文：先更新接收端，再轮换密钥。接收端在原有时间戳容差内接受任一有效签名。默认宽限期为 24 小时，
可指定 1 至 168 的整数小时数。轮换仅在本次返回新密钥和截止时间。请在截止前确认接收端可用新密钥
验签，随后可提前结束宽限期。到达截止时间后，新投递尝试和重试仅使用当前密钥；工作进程清理过期的
旧密钥。连续轮换仅保留紧邻的新旧两代密钥。
