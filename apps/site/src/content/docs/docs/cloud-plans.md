---
title: Hourmere Cloud plans
description: Compare Free, Pro and Team, learn what changes on downgrade, and check which features your space can use.
---

[简体中文](#简体中文)

Cloud operators assign plans per space. Switching spaces can change what you can do.
A booking page uses the plan of the space that owns the event.

## Compare plans

- **Free** includes one member (the owner), website embeds, automatic Zoom and
  Google Meet meetings, webhooks and 60 shared API and MCP requests per minute.
  Booking pages and embeds show “Powered by Hourmere”.
- **Pro** includes Free features for one member, removes that credit from booking
  pages and embeds, and raises the shared budget to 600 requests per minute.
- **Team** includes Pro features and adds multiple members, round robin, collective
  scheduling and team analytics. The shared budget is 600 requests per minute.

These are plan limits. The operator can restrict a feature or lower a limit.
Spaces with a plan block [website embeds](/docs/embedding#allow-websites-for-a-cloud-space)
until a verified owner or admin approves the website in the booking space.
[Custom booking domains](/docs/custom-domain-setup) are off by default and
unavailable in Cloud v1. A Pro or Team plan alone does not activate them.

The custom workflow email editor is off by default. Approved Pro and Team spaces
can save and preview custom text
when the booker is the only recipient. Eligible custom messages include
unsubscribe and report links. [Delivery limits](/docs/notifications) still apply. Follow-up host notes stay off.

Personal spaces stay single-owner even on Team. Personal analytics are available on
every plan. Adding seats for invitees to a group event does not add team members.
Integrations still require the relevant provider connection and instance settings.

**Self-hosting includes every available feature without a Cloud plan.** Your
operator controls configuration, provider connections and rollout. Self-hosted
booking pages keep the Hourmere credit.

## What happens if my plan changes?

Existing bookings, management links and essential notifications keep working.
Records follow the usual retention rules. You can still view authorized records,
cancel bookings, remove members, revoke links and disable or delete automations.

If you reach a limit, make room before adding more. Pending invitations do not reserve
seats. If the team has more members than the new limit, new team bookings and changes
such as creating events pause until the team fits. Nobody is removed automatically.

Features you lose stop accepting new uses. Free restores the booking-page credit.
Skipped automation runs are not replayed. After access returns, turn paused
automations back on yourself.

## Check the current space

Switch spaces to see the features and limits that apply there. For integrations,
use a read or full API key with `hourmere entitlements` or the MCP tool
`get_organization_entitlements` without arguments. [REST discovery](/docs/api-conventions)
also works with an authorized browser session. A missing response means the plan is
unknown. A null plan means self-hosting or an unassigned Cloud space. Neither has a
shared plan budget. An unassigned Cloud space uses instance settings for team scheduling,
analytics and the embed list. It has
no custom domain or custom workflow email grant.

## 简体中文

云端运维方按空间分配套餐。切换空间后，可用功能可能变化。预约页始终使用活动所属空间的套餐。

### 套餐区别

- **Free** 可供一名成员（所有者）使用，支持嵌入预约页、自动创建 Zoom 和 Google Meet 会议以及 Webhook。API 和 MCP 每分钟共用 60 次请求额度。预约页及嵌入页显示“由 Hourmere 提供支持”。
- **Pro** 包含 Free 的功能，仍限一名成员。预约页及嵌入页会隐藏上述署名，API 和 MCP 每分钟共用 600 次请求额度。
- **Team** 包含 Pro 的功能，另外支持多名成员、轮询分配、集体会议和团队分析。API 和 MCP 每分钟共用 600 次请求额度。

以上为套餐上限，运维方可限制功能或降低额度。已分配套餐的空间默认禁止[网站嵌入](/docs/embedding#allow-websites-for-a-cloud-space)，须由预约所属空间已验证的所有者或管理员批准网站来源。
[自定义预约域名](/docs/custom-domain-setup#简体中文)默认关闭，云端第一版暂未开放。仅分配 Pro 或 Team 套餐不会启用该功能。

自定义工作流邮件编辑器默认关闭。
获准试点的 Pro 和 Team 空间可保存和预览仅发给预约者的自定义文案。
符合发送条件的自定义邮件均包含退订和举报链接，并受发送限额约束。跟进邮件的主持人备注继续关闭。

个人空间始终只有所有者一人，所有套餐都支持个人分析。团体活动的参与者名额不占用团队成员名额。
集成服务仍需相应的账号连接和实例配置。

**自托管无需云端套餐即可使用所有已提供的功能。** 管理员负责实例配置、服务接入和功能开放。自托管预约页保留 Hourmere 署名。

### 降级后会怎样？

现有预约、管理链接和必要通知继续有效，记录按原有期限保留。你仍可在权限范围内查看记录、取消预约、移除成员、撤销链接，以及停用或删除自动化。

达到上限后，需先腾出名额才能新增。待处理邀请不预留成员名额。若成员数超过新上限，团队将暂停接受新预约，也无法创建活动等，直到人数降至上限以内。系统不会自动移除成员。

失去的功能暂停接受新操作。降至 Free 后，预约页恢复署名。已跳过的自动化任务不会补发。恢复权限后，请手动重新启用已暂停的自动化。

### 查看当前空间

切换空间后，界面会更新可用功能和额度提示。使用只读或完整权限的 API 密钥即可运行 `hourmere entitlements`，也可调用无参数的 MCP 工具 `get_organization_entitlements`。已获授权的浏览器会话也可通过 [REST 接口](/docs/api-conventions)查询。查询失败或字段缺失表示套餐未知。套餐为 `null` 表示自托管或云端未分配套餐，均无套餐附加的共享请求额度。未分配套餐的云端空间沿用实例的团队排期、分析及嵌入来源设置，无法使用自定义域名或自定义工作流邮件。
