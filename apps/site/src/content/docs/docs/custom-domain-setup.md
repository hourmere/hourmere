---
title: Custom booking domains
description: Connect a subdomain for your space’s booking pages, check DNS and HTTPS, and switch back to the main links.
---

[简体中文](#简体中文)

Use a name you control for reusable event links, such as
`https://meet.example.org/team/Acme/demo`. The same path on your main Hourmere
site keeps working. Save that main link before you start.

Custom domains are off by default and **not yet available in Hourmere Cloud v1**.
They are [planned for Pro and Team](/docs/cloud-plans). Self-hosted installations
need [operator enablement](/docs/self-hosting#custom-booking-domains) and no paid plan.

## Connect a subdomain

1. Sign in on the main site with a verified account. Select the space that owns
   the event and open **Custom booking domain** under **Personal settings** or **Team settings**. The personal owner
   or a team owner or admin can manage one name per space. Complete team single
   sign-on if required.
2. Enter a previously unused public subdomain in **Booking hostname**. Replace
   the example with your own name. Use ASCII letters, digits and hyphens in
   labels. Omit the scheme, port, path and trailing dot. Apex domains, wildcards,
   internationalized names (including `xn--`) and operator-reserved domains
   are ineligible.
3. Select **Review hostname**. Check the spelling and whether your parent domain
   shares sensitive cookies with subdomains. Those cookies may reach the booking
   server, and the name will appear in public certificate logs. Select
   **Connect domain** only when ready.
4. **Copy the TXT value immediately.** Hourmere shows it once. Save it before
   leaving the page or switching spaces. Add both records at your DNS provider
   using the names and values in **DNS verification**.

For the example zone `example.org`, a provider that appends the zone needs
only the short names below. If it asks for full names, copy the names from
Settings. Avoid adding the zone twice.

- **TXT** at `_hourmere-booking.meet` proves control. Paste the entire value
  starting with `hourmere-booking=`. Publish only one booking proof here.
- **CNAME** at `meet` points directly to the **CNAME target** shown in Settings.
  Choose DNS-only mode. Disable proxying and CNAME flattening for this record.

**Keep both records published.** Hourmere rechecks them throughout the connection.
This proof gives no sign-in or single sign-on rights.

## Check progress and renew proof

The visible panel refreshes every 30 seconds and when you return. **Refresh
status** and **Retry** read the latest result without starting a DNS check.
Check **Next check** and allow time for DNS changes to reach both resolvers.

- **Domain pending verification** — Both records must pass within 48 hours.
  The name is still unreserved. If the request expires, start again.
- **Domain verified** — DNS passed. Wait for Hourmere to check the HTTPS
  certificate before sharing.
- **Domain active** — The last activation succeeded. In **Event types**, select
  **Copy link** next to a free event. Check that the link uses your subdomain and opens the form
  over HTTPS. The hostname alone has no home page. If Hourmere gives you a
  main link, share it as supplied.
- **Domain suspended** — Use main. Check for changed or missing DNS records,
  restore the direct CNAME and rotate the TXT proof. Contact the operator for
  a hold or a persistent certificate problem.
- **Verification unknown** or unavailable status — A check may be incomplete
  or the two resolvers may disagree. Keep sharing main links and check again.
  A failed DNS check calls for comparing both records with Settings.

Hourmere normally checks DNS about every six hours. **Proof valid until** is
the current deadline, up to 24 hours after the last successful check. An
inconclusive check cannot extend it. Use main links if availability is unclear.

If you lose the TXT value or approach **Rotation due by** (at most 365 days),
choose **Rotate proof → Confirm rotation**. Replace the existing TXT value in
place within 48 hours and before the old proof expires. A pending value is
invalidated immediately. On an active domain the old proof can remain valid
until the new one passes, within the original deadline. Each space can request
five proofs per 24-hour window, including rotations.

## Share the right link

The custom name serves this space’s reusable booking pages, such as
`/alex/intro` and `/team/Acme/demo`. Keep the exact case. The form loads from
the main site. If it is blocked, choose **Open on Hourmere**. Check for a
confirmation before submitting again.

Sign-in, settings, profiles, team home pages, polls, routing forms, one-time
links, paid bookings, waitlist verification, management, rescheduling and
cancellation stay on main. So do APIs and [widget code](/docs/embedding).
Leave existing embeds unchanged. Generate fresh [email snippets](/docs/open-time-snippets)
after a change. Previously sent links cannot be updated.

## Disconnect or change plans

Share main links first. For a planned removal choose **Disconnect domain →
Confirm disconnect**, then remove both DNS records. If a downgrade or restriction
removes access, Hourmere discards a pending request or retires the verified name
automatically. You can still inspect and disconnect any remaining request.
Remove both records once disconnection is confirmed. Existing bookings, private
links and essential notifications continue.

Retirement frees the space’s slot, so the name may disappear from Settings.
Old HTTPS links **may** redirect to main for up to 24 hours, only after DNS
passes again and while proof and a cached certificate remain valid. They can
stop working immediately. A retired name stays reserved for at least seven days
and until cleanup finishes. Once released, it requires a new connection and
fresh proof, even after an upgrade.

## 简体中文

你可以用自己的域名分享可重复使用的活动预约链接，例如
`https://meet.example.org/team/Acme/demo`。主站上路径相同的预约链接始终有效，请先保存。

自定义域名默认关闭，**Hourmere 云端服务第一版暂未开放此功能**。
该功能已列入 [Pro 和 Team 套餐规划](/docs/cloud-plans#简体中文)。
自托管无需付费套餐，须由[运营方启用](/docs/self-hosting#自定义预约域名运维)。

### 连接子域名

1. 用已验证的账号登录主站，切换到活动所属的空间，在**个人设置**或**团队设置**中打开**自定义预约域名**。
   每个空间限一个域名。个人空间由所有者管理，团队空间由所有者或管理员管理。
   团队要求单点登录时，请先完成认证。
2. 在**预约主机名**中填写自己控制、从未使用过的公网子域名。请将示例换成你的域名，
   各段只用 ASCII 字母、数字和连字符，省略协议、端口、路径和末尾的点。
   不支持根域名、通配符、国际化域名（含 `xn--`）或运营方保留的域名。
3. 选择**核对主机名**，检查拼写，并确认父域是否与子域共享敏感 Cookie。
   浏览器可能会将这些 Cookie 发往预约服务器，公开证书日志也会显示该主机名。
   确认后选择**连接域名**。
4. **立即复制 TXT 记录值。** 验证值只显示一次，请在离开页面或切换空间前保存。
   按 **DNS 验证**区域显示的名称和值，在 DNS 服务商处添加以下两条记录。

以 `example.org` 为例，如果服务商自动补全域名，只需填写下面的短名称。
如果要求完整名称，请从设置中复制，避免重复添加后缀。

- 在 `_hourmere-booking.meet` 添加 **TXT**，用来证明你控制该域名。
  粘贴以 `hourmere-booking=` 开头的完整记录值，同一位置只保留一个预约验证值。
- 在 `meet` 添加 **CNAME**，直接指向设置中显示的 **CNAME 记录目标**。
  选择仅 DNS 模式，关闭该记录的代理和 CNAME 扁平化功能。

**连接期间请保留两条记录。** 系统会持续复查。这项验证不授予登录或单点登录权限。

### 查看进度与更换验证值

页面可见时每 30 秒刷新一次，返回页面时也会刷新。**刷新状态**和**重试**只读取最新结果，
不会立即发起 DNS 检查。请查看**下次检查时间**，等待两台解析器都能查到更新后的记录。

- **域名待验证** — 两条记录须在 48 小时内通过验证，等待期间不会保留域名。申请过期后请重新连接。
- **域名已验证** — DNS 已通过，请等待系统检查 HTTPS 证书后再分享。
- **域名已启用** — 上次启用成功。请在**活动类型**列表中找到免费活动，选择**复制链接**，核对链接中的子域名，
  确认能通过 HTTPS 加载表单。单独访问域名没有首页。如果复制到的是主站链接，请直接分享该链接。
- **域名已暂停** — 请使用主站链接。检查记录是否被更改或删除，恢复直连的 CNAME 并更换 TXT 验证值。
  若运营方已冻结域名或证书问题持续存在，请联系运营方。
- **验证状态未知**或暂时无法获取状态 — 检查可能尚未结束，或两台解析器结果不一致。
  请继续分享主站链接，稍后再查看。若 DNS 检查失败，请按设置逐项核对两条记录。

系统通常约每六小时复查一次 DNS。**验证有效期至**显示本次验证的有效期限，
最长为上次检查成功后的 24 小时。结果不确定时不会延期。无法确认可用性时，请使用主站链接。

遗失 TXT 验证值或临近**更换验证值的截止时间**（最长 365 天）时，选择**更换验证值 → 确认更换**。
请在 48 小时内且在原验证过期前，直接修改原 TXT 记录的值。待验证的旧值立即失效。
已启用的域名在新值验证通过前，旧值最多可沿用至原有效期结束。每个空间每 24 小时最多申请
5 次验证值，包括更换验证值。

### 分享预约链接

自定义域名仅用于本空间可重复使用的活动预约页，例如 `/alex/intro` 和 `/team/Acme/demo`，
请保留原有大小写。表单由主站加载。若浏览器拦截表单，可选择**在 Hourmere 打开**。
重新提交前，请先检查是否已收到预约确认。

登录、设置、个人主页、团队主页、投票、分流表单、一次性链接、付费预约、候补验证、
管理预约、改期和取消都在主站进行。API 和[嵌入代码](/docs/embedding)也使用主站。
已有嵌入代码无需修改。域名变更后，请重新生成[邮件中的可选时段](/docs/open-time-snippets)，
已经发出的链接不会自动更新。

### 断开域名或更改套餐

请先分享主站链接。主动停用时，选择**断开域名 → 确认断开**，再删除两条 DNS 记录。
如果降级或权益限制导致空间失去使用权限，系统会自动撤销待验证的申请或停用已验证的域名。
你仍可查看并断开剩余的申请。确认断开后请删除两条记录。现有预约、私密管理链接和必要通知继续有效。

停用后，空间会腾出名额，设置中可能不再显示该域名。只有 DNS 复查通过、验证仍有效且服务器仍缓存
有效证书时，旧 HTTPS 链接才可能跳转到主站，最长 24 小时，**也可能立即失效**。
停用的域名至少保留七天，清理完成后才能释放。释放后即使升级套餐，也须重新连接并使用新的验证值。
