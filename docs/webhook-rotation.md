# Webhook signing-secret rotation

When you choose a grace period, Hourmere stores the former current secret as the
previous secret, using the same authenticated encryption and `WEBHOOK_ENCRYPTION_KEY`.
During that period, each attempt sends both signatures in one header.

```text
Webhook-Signature: v1=<new-digest>,v1=<previous-digest>
```

Each value uses the existing `v1` protocol. The input is the `Webhook-Timestamp`
value, a literal `.` and the original request body bytes. The key is the whole
UTF-8 signing secret including `whsec_`. The digest is lowercase hexadecimal
HMAC-SHA256. Receivers split the header on commas, trim optional whitespace, and
verify any entry with exactly 64 lowercase hex digits after `v1=`. Reject the header
if it contains repeated `v1=` digests or more than eight entries, counting empty or
malformed entries toward the limit. Compare decoded digests in constant time and
accept if any entry matches a configured secret.
Check timestamp freshness with the receiver's existing tolerance before processing the
event. For direct HTTP receivers the guide recommends five minutes.

## Rotate and end grace

| Action | REST under `/api/v1` | MCP | CLI |
|---|---|---|---|
| Rotate | `POST /webhooks/{id}/rotate-secret` | `rotate_webhook_secret` | `webhooks rotate-secret` |
| End grace early | `POST /webhooks/{id}/end-secret-grace` | `end_webhook_secret_grace` | `webhooks end-secret-grace` |

Rotate accepts an optional REST JSON body `{ "gracePeriodHours": 24 }` or MCP/CLI
input `{ id, gracePeriodHours? }`. The integer range is 0 through 168 hours, inclusive.
Omitting the duration or specifying `0` switches immediately to the new secret and
keeps one signature per delivery. The dashboard defaults to 24 hours and offers an
immediate switch. The result is `{ secret, graceEndsAt }`. `graceEndsAt` is the ISO 8601
UTC rotation time for an immediate switch and the UTC deadline when you choose grace.
The new secret is available once in this result.
Use a private CLI output file or explicit `--json` to direct the response to a secret
store. The previous secret is never returned. OpenAPI describes both REST operations.

To return to single-signature delivery immediately during an active grace period, call
the end-grace action. Install the new secret at the receiver before ending grace.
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
and delivery history omit secrets and signatures. Request logs, error diagnostics and
validation messages redact signing secrets.

## Migrate a receiver

1. Before choosing a grace period, update any receiver that compares the whole header
   to one expected `v1=` value. Use the comma-separated parser above and test both the
   current single-signature header and a two-entry header where the configured secret
   matches the second entry. Update older n8n or Zapier integrations that require a
   single signature. Choose an immediate switch if the receiver still requires one
   signature. [Published Node.js verification example](https://hourmere.com/docs/webhooks#nodejs-verification-example)
2. Rotate with a grace period and copy the new key directly to the receiver's secret store.
   Keep the response out of application logs, shell transcripts and tool history.
3. During grace, the header carries current and previous signatures. A receiver with
   one configuration slot can keep verifying with its previous key until it switches.
   Confirm every receiver can verify with the new key alone before `graceEndsAt`.
4. Remove the previous key from the receivers once the switch is complete. Use an
   [end-grace operation](#rotate-and-end-grace) to delete it from Hourmere early and
   resume single-signature delivery using the current key.

Coordinate one rotation at a time. If the rotate response is lost, a fresh rotation
returns a usable key and drops any original secret that was two generations old.
Self-hosters should update all web and worker processes before their first rotation.

**中文**

如果现有接收端将整个签名标头与单个 `v1=` 值比较，请在选择宽限期前改为按逗号拆分并去除每项
首尾的空白。拒绝超过 8 项的标头，空项和格式错误的项也计入。只将 `v1=` 后紧跟 64 位小写十六进制
字符的项用于验签，其中有重复摘要时拒绝整个标头。在原有时间戳容差内（直连接收端建议 5 分钟），以恒定
时间比较解码后的摘要，任一项匹配即可通过。请测试单签名标头和配置密钥匹配第二项的双签名标头。

宽限期内，投递标头包含新旧两个签名，仍使用旧密钥的接收端可以继续验签。控制台默认提供 24 小时宽限期。
REST、MCP 和 CLI 接受 0 至 168 的整数小时数。省略或指定 0 均立即切换并保持单签名。轮换仅在本次返回
新密钥和期限。所有接收端能仅凭新密钥验签后，可以使用[提前结束宽限期操作](#rotate-and-end-grace)删除
Hourmere 保存的旧密钥。宽限期结束或届满后，新开始的投递和重试仅使用当前密钥。工作进程清理过期的旧密钥。
请求日志、错误诊断及校验消息均会隐藏签名密钥。
