---
title: Delete an account or team
description: Export bookings, resolve ownership, confirm deletion and use a private receipt to check progress or recover before the deadline.
---

[中文操作指南](#中文操作指南)

Self-service deletion is **off by default**. When your instance offers it, use a verified
account in a browser. If the option is unavailable or you need a broader export or erasure,
contact your instance operator. For Hourmere Cloud, you can still email
[privacy@cobaltmere.com](mailto:privacy@cobaltmere.com).

**Export first.** In each space you need, open **My bookings** and
[export bookings as CSV](/docs/booking-export). Check the selected space, filters and date
range. Keep the files private. This export covers bookings, not your entire account.

## Delete your account

1. In **Personal settings**, choose **Delete account**. This includes your personal space.
   You lose access to all teams, but the teams continue unless separately deleted.
2. Resolve each ownership warning. A continuing team needs another active owner and,
   if it requires single sign-on (SSO), an accepted recovery owner with an active account.
   Where available, [transfer ownership](/docs/api-conventions#team-ownership-transfer)
   under **Team members**. Wait for acceptance. A pending offer is insufficient.
   If the team should also close, request team deletion yourself first. You can then
   refresh the account preview without waiting for the team to be erased.
3. Review the effects and estimated UTC deadlines. Request a code at your verified email
   address. Enter the full single-use code in the same browser within ten minutes and
   confirm deletion. If the preview changes, review it again.
4. You are signed out on all devices. Keep your private receipt and exact deadlines from
   the confirmation or email. Invitations you issued and your credentials stop working.
   Calendar and conference accounts disconnect.

## Delete a team

1. Switch to that team. Only a verified owner can choose **Delete team** in **Personal settings**.
   If linked directory mappings block deletion, follow the approved
   [SCIM unlink procedure](/docs/scim) first.
2. Check the member, booking and integration counts and both estimated deadlines.
   Enter the team's current URL slug exactly as shown. Verify your identity in the same
   browser using the email link or the required SSO provider. Return to the original tab
   and approve deletion separately. If verification expires, start again.
3. Team access and public pages close immediately. Invitations, grants and provisioning
   tokens stop working. Each member is sent a private notice with the receipt and exact
   deadlines. Other teams, personal spaces and members' own connections stay available.
   The team slug is held until deletion completes. An earlier rename reservation keeps
   its original expiry.

## What cancellation cannot undo

Hourmere cancels future meetings it manages in the deleted space. Account deletion also
cancels future team meetings that still require you as a host. Completed handoffs, unrelated
seats and meetings already underway are unaffected. Invitees and guests are sent separate
cancellations without the deletion reason. Manage imported meetings at their source.
Unpaid holds expire. Refund obligations continue, and payment verification can take time.

Downloaded files and messages already delivered cannot be recalled. Check external
calendars and conference services for remaining copies. For attendee records held by
another host, ask that host for erasure. Admission records stay with a continuing team.

## Check progress or cancel

Use the receipt for the right request. Keep it private and never paste it into a URL.
The receipt gives **exact UTC times**. Each request has its own clock from confirmation.

- Access stops immediately. Cancellation must finish **before 28 days (672 hours)**.
  At that instant deletion becomes irreversible, even if the status still says pending.
- Hourmere finishes deleting in-scope live data **before 30 days (720 hours)**.
  Backup copies expire within a further 30 days. A completed status covers live data.
  Check any unresolved external copies or failed meeting notifications separately.

**Account.** From sign-in, open **Account deletion status** (`/app/deletion/account`).
Use the receipt to check progress. To cancel, enter your verified email address and
request a new recovery code. For privacy the response does not confirm whether an account
exists. Enter the new code within ten minutes and explicitly cancel. Requesting a code
does not stop the clock.

**Team.** Sign in to an available space. In **Personal settings**, open **Team deletion status**
(`/app/deletion/team`) and enter the team receipt. Only someone who was an owner at the
request and still holds that membership with an active account can cancel. Complete fresh
verification and confirm cancellation. Members are notified privately.

**Both pending?** Recover your account first and sign in again. Then cancel each team
separately before its own cutoff, which may be earlier. Another owner cannot cancel
your account request. Team recovery requires eligible active ownership, including an
accepted recovery owner where SSO is enforced.

After recovery, sign in again, review memberships, reconnect services, replace revoked
keys and invitations, and explicitly republish eligible settings. Discarded jobs stay
inactive. Cancelled meetings stay cancelled. Arrange new bookings as needed.

## 中文操作指南

自助删除默认关闭。实例启用后，请用已验证的账户在浏览器中操作。若没有入口，或需要导出更多数据、
申请其他删除服务，请联系实例运营方。Hourmere Cloud 用户仍可发邮件至
[privacy@cobaltmere.com](mailto:privacy@cobaltmere.com)。

**先导出预约。** 请分别切换到需要备份的空间，在**我的预约**中核对筛选条件和日期范围，
[导出预约 CSV](/docs/booking-export) 并妥善保管。文件仅包含预约数据。

### 删除自己的账户

1. 在**个人设置**中选择**删除账户**。个人空间会一并删除。你将失去所有团队的访问权限，
   各团队会继续存在，除非另行申请删除。
2. 逐一处理所有权提示。保留的团队必须另有可用的所有者。强制单点登录（SSO）的团队还需有
   已接受恢复职责且账户可用的所有者。若已启用所有权转让，请在**团队成员**中发起转让，
   等对方接受后再继续。仅发出邀请无效。如果团队也要关闭，请先自行申请删除该团队，
   然后刷新账户预览，无须等待团队清除完毕。
3. 核对影响和两个预估的 UTC 截止时间，向已验证邮箱请求一次性验证码。
   在十分钟内用同一浏览器输入完整验证码，确认删除。预览有变动时请重新核对。
4. 所有设备都会退出登录。请保存确认页面或邮件中的私密回执和准确截止时间。
   你发出的邀请和访问凭据会失效，日历与会议服务会断开连接。

### 删除团队

1. 切换到目标团队。仅已验证的团队所有者可在**个人设置**中选择**删除团队**。
   如果目录映射阻止删除，请先按[SCIM 操作指南](/docs/scim)完成授权解绑。
2. 核对成员、预约和集成数量以及两个预估截止时间。按原样输入当前团队网址标识，
   在同一浏览器中使用邮件链接或指定的 SSO 服务验证身份，返回原标签页，单独确认删除。
   验证过期后请重新开始。
3. 团队访问权限立即停止，公开页面关闭，邀请、授权和预配令牌失效。系统会向每位成员单独发送
   含回执和准确截止时间的通知。其他团队、个人空间及成员自己的连接不受影响。
   当前团队网址标识在清除完成后释放，曾用标识的保留期限不变。

### 即使撤销删除也无法恢复的内容

Hourmere 会取消被删除空间内由本系统管理的未来会议。删除账户时，其他团队仍需你主持的未来会议
也会取消。已完成交接的会议、无关席位和已开始的会议不受影响。系统会分别向预订人和来宾发送
取消通知，不透露删除原因。导入的会议请在来源系统管理。未付款占位会失效，退款义务仍然有效，
付款情况可能需要进一步核实。

已下载的文件和已送达的消息无法收回。请检查外部日历和会议平台中是否还有副本。
如需删除其他主持人保管的参会记录，请联系对方。保留的团队会继续保存其成员准入记录。

### 查询进度或取消删除

请使用对应的私密回执，不要把回执放在网址中。每项申请从确认时单独计时，以回执所列的 **UTC 时间**为准。

- 访问权限立即停止。须在 **28 天（672 小时）届满前**完成取消。即使状态仍显示等待删除，
  到期后也无法撤销。
- Hourmere 会在 **30 天（720 小时）届满前**清除范围内的在线数据。备份最多再保留 30 天。
  删除完成指在线数据已清除。请另行核对未解决的外部副本和发送失败的会议取消通知。

**账户。** 从登录页打开**账户删除状态**（`/app/deletion/account`），输入回执查询进度。
如需取消，输入已验证的邮箱并请求新的恢复验证码。为保护隐私，页面不会透露账户是否存在。
请在十分钟内输入新验证码并明确确认取消。仅请求验证码不会暂停计时。

**团队。** 登录可用的空间，在**个人设置**中打开**团队删除状态**（`/app/deletion/team`），
输入团队回执。仅申请时已是所有者、仍持有原成员身份且账户可用的人可以取消。
重新验证身份并确认取消后，系统会分别通知成员。

**账户和团队都在等待删除时，**先恢复账户并重新登录，再在各自期限内逐一取消团队删除。
团队的截止时间可能更早。其他所有者无法代你取消账户删除。恢复团队时，仍须满足有效所有者
及强制 SSO 所需的恢复所有者要求。

恢复后请重新登录，核对成员身份，重新连接服务，补发邀请和密钥，并手动重新发布符合条件的配置。
已丢弃的任务不会恢复，已取消的会议需要重新预约。
