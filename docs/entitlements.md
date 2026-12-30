# Organization entitlements

The Cloud packages below are owner decisions. Storage, Cloud provisioning, offline
operator commands, server enforcement, organization embed controls and booking footer
attribution, discovery and dashboard hints are implemented. See the
[Cloud plans guide](https://hourmere.com/docs/cloud-plans) and
[discovery contract](api-conventions.md#organization-entitlements).
References describe `f5108186f`. In the tables
`S/` means `apps/server/src/` and `P/` means `packages/`.

## Which organization applies?

Resolve one policy for the resource owner. For management use the authorized acting
organization (session, organization-bound key or OAuth consent). For public links,
bookings and jobs use the persisted owner, never the visitor's session, host's personal
plan or a caller-supplied ID. Keep credential scope, current membership, role, SSO,
expected organization and resource checks independent. Switching spaces cannot move a
grant (`packages/auth/src/caller.ts:120-139,185-213,240-254`,
`packages/auth/src/mcp-oauth.ts:185`, `packages/db/migrations/0002_scheduling.sql:140,202`).

| Cloud plan | Grants under the instance ceiling |
| --- | --- |
| Free | One member including the owner, widget, automatic Zoom and Google Meet, webhooks, base API/MCP budget. Show “Powered by Hourmere” on booking and embedded pages. |
| Pro | Free plus a higher budget, custom domain, email templates and removal of that mark on booking and embedded pages only. Still one member. |
| Team | Pro plus multiple members, round robin, collective events and team analytics. |

Personal spaces stay owner-only and individual even with Team. A team on Free or
Pro stays a team with one seat. Never convert spaces or inherit a user's other plan.
Personal analytics stay available. Group capacity counts invitees, not members
(`packages/auth/src/organizations.ts:75-81,207-210`,
`packages/scheduling/src/event-types.ts:1737-1755`,
`apps/server/src/routes/analytics.ts:36-57`, `apps/server/src/routes/event-types.ts:381-387`).

## Resolution and storage

1. Use trusted deployment configuration, default self-hosted. Never infer Cloud from
   a plan or HOSTED_SIGNUP_URL (an attribution link, `apps/server/src/config.ts:268-279`).
   Apply deployment and instance constraints first, including provider readiness,
   rollout lists, DB guards and emergency stops. Cloud v1 always blocks paid bookings,
   SMS and custom roles, including renewal. Keep Cloud follow-up host notes off
   (`README.md:450-455`). Self-hosted has every existing capability subject to its
   current settings, ignores plan data and has **no** attribution removal switch.
2. In Cloud intersect the assigned plan with that ceiling. Then apply sparse operator
   restrictions (false, lower integer, smaller set). Use AND, minimum and intersection
   respectively. Reject unknown or widening overrides. A grant cannot enable an
   unwired feature or overrule personal-space invariants.
3. An unassigned Cloud organization uses the instance embed list, keeps the booking
   footer credit and has no additional organization request budget. It cannot use
   custom domains or custom workflow email. Never infer Free from null. A failed read or
   invalid policy is unknown, never null. Fail closed on admission, retain the mark
   and report temporary unavailability. Keep the Cloud stops at the instance layer.

Cloud requires `FOLLOW_UP_HOST_NOTES_ENABLED=false` on every plan. The separate
[workflow editor pilot](cloud-deployment.md#workflow-template-editor) defaults off.
In Cloud, `mail.templates` requires explicit Pro or Team assignment, effective
`workflows`, pilot approval, `CLOUD_WORKFLOW_TEMPLATES_ENABLED=true` and no stop or
restriction. Missing and cleared plans cannot grant it. Losing either grant
invalidates past approvals even if the operator later restores access. Re-enable
explicitly for future bookings. Only booker-only custom copy can be saved or
previewed. Delivery also checks the [custom mail safeguards](workflows.md#email-and-webhook-actions).
Self-hosted workflow copy still follows the notes switch.

Store the plan on the organization through a private one-to-one
`organization_entitlements` row keyed by `auth.organization.id` with cascade,
following `packages/db/migrations/0063_organization_branding.sql:8-14`.
Use a checked nullable `plan` (free/pro/team), validated JSON overrides (empty when
unassigned), monotonic revision and update time. Missing row means unassigned.
Keep versioned plan definitions in code. Keep overrides out of Better Auth metadata
(`packages/db/migrations/0001_auth.sql:15`). No subscription, Stripe lookup or tenant setter.

Operator CLI only. Show effective values and diff, then set, restrict or clear by UUID
with expected revision, actor and reason. Lock the organization even on first insert,
replace overrides explicitly on plan changes, record before/after and actor atomically.
Read through the same organization lock on writes, preserving existing quota lock order
(`docs/data-model.md:1944-1953,1972-1984`). Provision Cloud spaces with an explicit
operator-selected plan before exposing them, including new personal and
team spaces (`packages/auth/src/index.ts:550-566,637-641`). Backfill existing Cloud
spaces explicitly before rollout. A deliberate clear restores legacy behavior.

## Operator commands

Migration `0218` stores the policies used by Cloud requests and workers.
Booking pages and branding previews use the same organization policy resolver as
embed requests. Organization embed controls also require migration `0219`. Run the
offline CLI with the migrated server's trusted environment and database access. Set
`HOURMERE_DEPLOYMENT=cloud` only in the Cloud process environment. Unset, empty
and `self-hosted` keep self-hosted behavior. The sign-up link has no effect on mode.
The CLI loads the same [Cloud profile](cloud-deployment.md) as the server. Set
`CLOUD_DEFAULT_PLAN`, `SIGNUP=open` and `FOLLOW_UP_HOST_NOTES_ENABLED=false` in Cloud.
New spaces receive the configured plan on creation. Backfill existing spaces before
opening traffic.
Treat command output as private. Use operator IDs and ticket references without secrets
or customer data for actor and reason.

```sh
cli=apps/server/src/entitlements-cli.ts
org=00000000-0000-4000-8000-000000000001
node "$cli" show "$org"
node "$cli" diff set "$org" --plan team --overrides '{"team.members":8}'
node "$cli" set "$org" --plan team --overrides '{"team.members":8}' \
  --expected-revision 0 --actor ops-17 --reason pilot
node "$cli" restrict "$org" --overrides '{"team.members":5,"webhooks":false}' \
  --expected-revision 1 --actor ops-17 --reason capacity
node "$cli" clear "$org" --expected-revision 2 --actor ops-17 --reason rollback
```

Use the actual UUID and current `policy.revision` from `show`. Its diff compares effective
values with an unassigned organization on this instance. Prefix any change with `diff`
and omit the three audit flags to preview it against the current policy. The preview
does not reserve a revision. On conflict, read and review again. Every successful write
advances the revision, including a clear. `set` replaces all restrictions, so pass
`--overrides '{}'` to remove them. `restrict` merges a nonempty patch into an assigned
plan and refuses increases. Use flat keys, false, nonnegative integers and canonical
origin subsets. A subsequent instance reduction still wins. A failed read stops the
command without offering a default plan.

The report describes the organization ceiling. Host eligibility still depends on
the resource. The offline CLI cannot verify a payment account, so it leaves paid
bookings off. Custom roles remain disabled. [Custom booking domains](custom-domains.md)
default off and are unavailable in Cloud v1. When enabled for testing, Cloud requires
an explicit Pro or Team grant. Clearing the plan or losing the grant retires the binding.
`origins` is the operator ceiling for the separate organization list.

### Website embed controls

An assigned Cloud space starts with no approved parents. A verified owner or admin
replaces the list under **Booking embeds** in **Personal settings** or **Team settings**,
or sends a same-origin session
`PUT /api/v1/organizations/{organizationId}/embed-origins` with
`X-Expected-Organization-Id` and `{"origins":["https://www.example.com"]}`.
Use `{"origins":[]}` to stop embedding. API keys, MCP and the CLI cannot manage it.
Only exact origins accepted by the instance and any operator restriction can be saved.
`GET /api/v1/instance/embed` returns the active space’s effective list to eligible
member sessions. Its optional `embedMaxOrigins` is the lower of the policy limit and
the number of eligible instance origins, or zero when the widget is disabled.

For each Cloud document the server resolves the booking owner and filters saved origins
by the current ceiling, keeping the first eligible entries in saved order up to the
limit. Clearing the plan restores the instance list. Stored entries survive a clear
or a temporary restriction and can apply again on reassignment or restoration.
Saving again replaces even currently filtered entries. Self-hosted installations and
unassigned spaces ignore stored entries and have no organization editor.

### 运维命令

迁移后用服务端的可信环境执行上面的命令。仅在云端环境设置
`HOURMERE_DEPLOYMENT=cloud`，默认按自托管处理。云端命令和服务使用相同的[部署配置](cloud-deployment.md)。
新空间创建时会写入 `CLOUD_DEFAULT_PLAN` 指定的套餐，已有空间需在开放访问前逐一补齐。
已分配套餐的空间在**个人设置**或**团队设置**中管理嵌入来源。初始列表为空，禁止所有嵌入。只允许实例和运维策略均认可的来源。
清除套餐后恢复实例列表，保留已保存的空间列表。
云端请求和后台任务按资源所属组织执行策略。云端禁用跟进邮件的主持人备注。自定义工作流邮件默认关闭，
仅获准试点且拥有相应权益的 Pro 和 Team 空间可编辑及预览仅发给预约者的文案，发送时另行检查。
自定义预约域名默认关闭，云端第一版暂未开放。清除套餐或失去域名权益会使已绑定的域名退役。
降级保留原有记录，超额时可清理、撤销或取消。停用的自动化需手动重新启用，已跳过的任务不会补发。
用 `show` 获取当前修订号，写入前用 `diff` 预览。发生冲突时重新读取并核对。
`set` 必须明确替换全部限制，`restrict` 只能追加或收紧限制，`clear` 恢复未分配状态并递增修订号。
命令输出仅供运维人员查看，操作人和原因中请勿填写密钥或客户信息。

## Booking footer attribution

For each booking page read, resolve `branding.hideAttribution` for its stored owner.
The personal directory uses the personal organization, the team directory uses its
published organization and each event uses its own organization, even under a personal
handle. One-time links and embeds follow the event. Only `hideAttribution: true` removes
the mark. Unknown policy, requests in progress, errors and missing fields keep it visible.
Branding responses expose the same read-only boolean to authorized managers. There is no
toggle. Manage links, polls, routing forms, legal links, signup links and mail are unchanged.

云端 Pro 和 Team 空间获得该权益后，预约页及嵌入页自动隐藏页脚的“由 Hourmere 提供支持”。
个人目录使用个人空间的权益，进入活动后按活动所属空间判断。品牌设置预览同步显示结果。
自托管、免费、未分配套餐、权益受限或读取失败时均保留署名。法律链接、注册链接和邮件不变。

## Key register

Each key names a capability or a maximum at the stated scope. Entries without a tier
difference inherit the existing ceiling. Provider credentials, network allow-lists and
security policy remain operator controls.

| Feature keys | Existing boundary or proposed use | Evidence |
| --- | --- | --- |
| `embed.widget`, `embed.origins`, `embed.maxOrigins` | EMBED_ALLOWED_ORIGINS, 32 exact HTTPS origins with loopback HTTP exception | S/config.ts:142-157 |
| `meetings.zoom`, `meetings.googleMeet`, `meetings.microsoftTeams` | ZOOM_MEETINGS_ENABLED, GOOGLE_MEET_ENABLED and provider prerequisites. Teams requires the host's writable calendar | S/config.ts:158-159,598-605,721-726, S/routes/event-types.ts:97,636-643 |
| `webhooks`, `slack` | WEBHOOKS_ENABLED and encryption key, also required for Slack and workflow webhook actions | S/config.ts:160,608-610, P/webhooks/src/slack.ts:77-84,292-293, S/routes/workflows.ts:139 |
| `routing.forms`, `workflows` | ROUTING_FORMS_ENABLED including handle collision guard, WORKFLOWS_ENABLED | S/server.ts:1307-1329, S/routing-form-setting.ts:4-34, S/config.ts:414-417 |
| `booking.recurring`, `booking.slotSnippets`, `mail.hostNotes` | RECURRING_BOOKINGS_ENABLED, SLOT_SNIPPETS_ENABLED, FOLLOW_UP_HOST_NOTES_ENABLED | S/config.ts:353-357,371-376 |
| `booking.group`, `booking.waitlist`, `booking.polls`, `booking.oneTimeLinks` | Keep event eligibility, public privacy and admission rules | S/routes/event-types.ts:381-387,657-691, P/scheduling/src/meeting-polls.ts:1010-1059, P/scheduling/src/one-time-links.ts:143-170 |
| `team.roundRobin`, `team.collective`, `team.analytics` | Team only, including one-host round robin. Preserve host counts 1–8 and 2–8 and analytics role checks | P/scheduling/src/event-types.ts:1737-1755, S/routes/analytics.ts:36-57 |
| `team.publicHome`, `team.transfer`, `team.bulkCancel`, `team.handoffs` | TEAM_PUBLIC_HOME_ORGANIZATION_IDS (already up to 256 UUIDs), TEAM_OWNERSHIP_TRANSFER_ENABLED, TEAM_BOOKING_BULK_CANCELLATION_ENABLED, DEPARTURE_HANDOFFS_ENABLED | S/config.ts:126-141,238-243,361-370, P/scheduling/src/availability.ts:694-707 |
| `identity.scim`, `identity.oidc`, `identity.saml`, `api.mcpOAuth` | SCIM_PROVISIONING_ENABLED, SSO_OIDC_ENABLED, SSO_SAML_ENABLED, MCP_OAUTH_ENABLED. Gate new configuration, never weaken required authentication or deprovisioning | S/config.ts:237-250, P/auth/src/caller.ts:185-196 |
| `booking.paid`, `mail.sms`, `team.customRoles` | Cloud veto above PAID_BOOKINGS_ENABLED, SMS_PROVIDER=twilio and DB master/team policy | S/server.ts:948-962,1107-1115, S/custom-role-mode.ts:25-38, S/routes/instance.ts:83-85 |
| `branding`, `branding.hideAttribution`, `domain.custom`, `mail.templates` | Keep logo/color separate. Last three Pro+. [Booking domains](custom-domains.md#downgrade-removal-and-abuse) retire on loss of grant. The workflow pilot checks delivery separately | S/routes/branding.ts:90-126, S/routes/workflows.ts:128-137, S/routes/event-types.ts:247, P/mail/src/booking.ts:468, README.md:538 |

| Limit keys | Current ceiling and counting unit | Evidence |
| --- | --- | --- |
| `team.members`, `team.pendingInvites` | 100 memberships (1 Free/Pro), separately 100 unexpired pending invitations per team | P/auth/src/team-role-policy.ts:49-50,276-286, P/auth/src/invitations.ts:470-482 |
| `workflows.retained`, `workflows.enabledPerEvent`, `workflows.mailPerHour` | 100 per owner including drafts, 5 matching per event including all-event rules, 5 mails per owner/hour by default | P/workflows/src/limits.ts:8-11,30-39, S/config.ts:417-418 |
| `routing.unarchived`, `routing.total`, `routing.versionsPerForm`, `routing.liveReceiptsPerForm` | 100 and 1,000 per org, 1,000 versions/form, 100 live receipts/form (30 minutes, 10,000 instance-wide) | P/db/migrations/0072_routing_forms.sql:126-135,163-165, P/scheduling/src/routing-form-service.ts:1412-1416 |
| `links.active`, `links.activePerMember` | 1,000 active unexpired per org, 200 per ordinary team creator | P/scheduling/src/one-time-links.ts:20-22,152-170 |
| `webhooks.destinations`, `slack.destinations`, `identity.scimTokens` | 10 webhooks including disabled, separately 1 Slack destination and 10 active SCIM tokens per org | P/webhooks/src/service.ts:238-253, P/webhooks/src/slack.ts:177-188, P/auth/src/scim-tokens.ts:12,111 |
| `waitlist.livePerEvent`, `booking.inviteeReschedules` | 100 live entries/event including pending, 5 invitee reschedules by default | P/scheduling/src/waitlist.ts:43,515-524, S/config.ts:386 |
| `api.requestsPerMinute` | Shared budget below. Existing safety limits are 600/min per API key across REST and MCP and 120/min per MCP OAuth consent | P/auth/src/api-keys.ts:22-25, S/mcp/endpoint.ts:168-175,201-216 |

The shared budget is **60 Free / 600 Pro and Team** per organization per UTC minute. Atomically increment a DB counter keyed by organization and database
minute after credential resolution, once per authenticated API-key REST or key/OAuth
MCP request across replicas. Charge the credential's organization even when booking
someone else's public event. The event owner controls feature access
(`apps/server/src/mcp/bookings.ts:347-349,533-544`). Expire old windows. Changing keys or plans never resets
usage. Exclude browser sessions and anonymous traffic. Retain both credential limits.

Keep non-commercial controls outside overrides, including calendar access and conflict
selection (20/user), calendar reply ingress and reserved RSVP, export concurrency,
retention, invitation and recipient budgets, workflow mail reserve, IP/user throttles,
event booking rules and payload bounds (`packages/calendars/src/sync.ts:390-402`,
`apps/server/src/config.ts:173-197,304,336-352,377-418`,
`packages/workflows/src/limits.ts:12-41`, `apps/server/src/mcp/bookings.ts:340-349`,
`apps/server/src/routes/event-types.ts:432-440`,
`packages/scheduling/src/meeting-poll-policy.ts:4-24`).

## Enforcement and downgrade

- Recheck at service admission, including duplicate/reactivate, public availability,
  booking, poll finalization, native invitation acceptance and SSO/SCIM membership
  creation. Serialize counts with writes. Reject invitations when full, recheck on
  acceptance. Pending invites reserve no seat. Preserve authorized idempotent replays
  (`packages/auth/src/team-role-policy.ts:276-286`, `apps/server/src/sso-oidc-admission-write.ts:159-166`,
  `packages/scheduling/src/bookings.ts:2058-2103`, `packages/scheduling/src/routing-form-service.ts:848-873`).
- Keep records under normal retention. Over quota, block growth and allow reduction.
  Over seats, freeze new team bookings and productive writes until membership fits.
  Never evict automatically. Preserve authorized reads, cancellation, removal, revocation,
  security recovery and cleanup. No new team analytics queries without the grant.
- Lost features become read-only for authorized managers with disable/delete available.
  Stop new uses, public admission and optional sends. Recheck queued jobs before dispatch,
  suppress denied work without later backfill. Keep committed bookings, baseline notices,
  necessary provider cleanup and existing management links. Fall back to built-in mail
  and canonical URLs. Restore attribution immediately. Require explicit reactivation of
  paused automation after upgrade (`apps/server/src/routes/workflows.ts:47-49`,
  `packages/webhooks/src/delivery.ts:678-709`, `apps/server/src/routes/bookings.ts:740`).

## Implementation cards and contract rows

Paths below are relative to `/api/v1`. These are additive contracts. Update OpenAPI,
generated types, parity mappings and documented session exemptions together
(`CONTRIBUTING.md:524-532,537-574`).

| Card | Contract | Acceptance boundary |
| --- | --- | --- |
| Storage and operator CLI | Organization policy, audit history and shared minute counters. CLI show/set/clear as above. | Upgrade and fresh install, constraint coverage, stale revision refusal, no native metadata write or cross-org leak. |
| Server enforcement | After normal authorization, new plan denials use HTTP 403 `{"error":"entitlement_denied","key":"team.members"}` for feature or capacity. MCP tool error carries the same JSON, CLI preserves code/key. Time windows retain 429 `rate_limited` and Retry-After. | Keep existing instance, native protocol and privacy errors first. Public callers get neutral unavailable/not-found responses, never plan details. Race two admissions for the last seat and test queued work across downgrade (S/app.ts:672-693, S/mcp/tools.ts:146-160, S/caller.ts:48-55). |
| Discovery, UI, docs and acceptance | Public GET `/instance` keeps existing fields and exposes only common ceilings. Add `organization.entitlements` to GET `/me` and the same effective `{plan,features,limits,revision}` at GET `/organizations/{organizationId}/entitlements` for the current authorized member, read/full key or equivalent MCP tool and CLI. No overrides, usage or origins. | Omit on redacted /me and deny direct reads under the same guard (S/app.ts:897-903). Private no-store, vary Cookie/Authorization. Refresh on space switch or denial. Absent or failed discovery is unknown. Test en/zh-CN, two spaces, all tiers, null and self-hosted (S/routes/instance.ts:108-113,160-200, S/app.ts:886, S/me.ts:145-156). |
| Embed list storage and management | Separate organization list. Verified owner/admin session PUT `/organizations/{organizationId}/embed-origins` replaces exact origins under the instance cap. GET `/instance/embed` returns only the effective list to existing eligible sessions. | Assigned Cloud starts empty. Empty denies all. Null plan (including clear) and self-host use instance origins, ignoring stored lists. Reject wildcards, foreign writes and out-of-ceiling entries (S/routes/instance.ts:231-255, S/config.ts:142-157). |
| Embed enforcement | Resolve booking path owner before HTML. Intersect stored and current instance lists when widget granted. Use one decision for admission and CSP `frame-ancestors`. | Fail closed with `403 embedding_not_allowed` and no-store. Test instance shrink, wrong parent and cross-space navigation (P/core/src/embed.ts:33-75, S/app.ts:768-774, S/security-headers.ts:158-169). |
| Booking and embed attribution | Return only `hideAttribution` from owner-resolved public booking data. Hide only the footer mark on those pages for explicit true. | Default visible on error, stale navigation, Free, null and self-host. Keep legal links, other pages and email unchanged (`apps/web/src/public/PublicLayout.tsx:215-255`, P/mail/src/booking.ts:468,614-617). |
