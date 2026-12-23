---
title: SCIM provisioning
description: Connect an identity provider to provision team users and mapped child-team groups.
---

SCIM 2.0 lets an identity provider (IdP) manage a team's directory entries and mapped
group rosters. Every Hourmere installation, including self-hosted instances, has the same
feature without a subscription or license. SCIM governs provisioning. [SSO](/docs/sso)
governs sign-in.

## Connect your identity provider

1. In a team space, open **Team settings → Enterprise sign-in and provisioning → SCIM provisioning tokens**. A team owner can
   create or rotate a token. Owners and admins can list or revoke tokens.
2. Configure the IdP's SCIM 2.0 connector to use
   `https://<hourmere-host>/scim/v2/<organization-id>` and bearer authentication.
   Use the team UUID, available under **Team settings → Enterprise sign-in and provisioning → SCIM team mappings**, and keep the
   token in the IdP's protected credential configuration.
3. Test the connection. An authenticated `GET /ServiceProviderConfig` relative to the
   base URL should return 200 with PATCH and filtering supported. Test a pilot user
   before assigning a larger roster. Use `userName` for matching users.
4. To sync a Group, first link its exact, case-sensitive directory `externalId` to an
   existing child team in **Team settings → Enterprise sign-in and provisioning → SCIM team mappings**. The current owner of each
   team must approve the same request with fresh proof in their own team. Assign the
   Group in the IdP after the link is in place.

A provisioning token authenticates only to its own organization's SCIM URL. The
complete value appears once, after creation or rotation. Keep it out of URLs, support
tickets, screenshots, shell history and proxy or monitoring logs. Use HTTPS with a
stable public URL. If you restrict source addresses at your reverse proxy, configure
Hourmere to trust forwarded client addresses only from that proxy.

## Tested providers

| Provider | Evidence |
| --- | --- |
| Keycloak 26.8.2 with the Shebang Labs outbound SCIM plugin v0.1.1 | A pinned local fixture with synthetic identities exercised User creation and updates, suspension, reactivation, retirement and Group roster changes. The suite also covers credential rotation and recovery. Some checks, including Group PUT, use direct Hourmere requests. |
| Okta | Synthetic HTTP fixtures replay User GET and full PUT. A live tenant has yet to be tested. |
| Microsoft Entra ID | Synthetic HTTP fixtures cover scheduled and legacy on-demand User PATCH and Group member-removal variants. A live tenant has yet to be tested. Use `userName` matching. |
| Google Workspace and other connectors | Untested. Validate the connector with a pilot before assigning a production roster. |

The [local lifecycle acceptance matrix](https://github.com/hourmere/hourmere/blob/main/docs/scim.md#local-lifecycle-acceptance)
lists the exact requests exercised by the Keycloak fixture.

## Membership and Groups

- An active User with an eligible work address can receive an invitation. The
  person proves control of their verified mailbox and own account to claim the
  membership. Instance signup policy applies. Claims expire
  after 48 hours. Existing members with an invitation-free claim can follow
  the OIDC attachment procedure below. Returning members may need separate
  re-admission proof.
- Deactivation blocks managed team access and revokes the member's team
  sessions, API keys and MCP OAuth grants. User DELETE also retires the SCIM
  resource. The person's account, personal space, other teams and booking
  history are preserved. Reactivation can restore team access after applicable
  blockers are cleared. Affected team credentials must be created again.
- Deactivating an unlinked User pauses acceptance of its pending SCIM invitation.
  Deleting the User cancels pending SCIM invitations for unfinished claims. Changing
  or clearing the work address invalidates its pending claim and blocks acceptance
  through its SCIM invitation. An administrator can independently issue or renew an
  invitation under the team's usual rules.
- Groups manage only the directory-sourced roster of one explicitly mapped child
  team. Nested groups and role mapping are unsupported. Group DELETE removes its
  managed roster and keeps the child team, manual members and booking history.
  Reassign hosted event types and unfinished bookings in the child before removing
  a member whose departure would affect them.
- If a child owner promotes a directory-managed member to admin, a parent
  directory request to deactivate or DELETE that User fails in full with SCIM
  403 `mutability`. Other memberships and the parent User stay as they were.
  The child owner can resolve the role through ordinary team administration
  before the IdP retries the whole request.
- The child team's [audit log](/docs/audit-log) shows directory roster additions,
  removals, suspensions, reactivations and team credential revocations. It
  identifies the child membership and the SCIM system actor. The log omits
  directory attributes and parent credential identifiers.

## Attach an existing member through OIDC

Directory attachment requires SCIM provisioning, OIDC enabled on the instance and
an explicit owner binding to an enabled OIDC provider on the same team. The provider
needs current, positively rechecked domain verification.

1. As a team owner, switch to the team and open **Team settings → Enterprise sign-in and provisioning → Directory claims**.
   With an existing SCIM connection, choose the provider under **SSO connection**,
   select **Save binding** and confirm your identity in the same browser. A team
   administrator can review claim status and expiry. Binding and renewal are owner actions.
2. As the member, start a fresh Hourmere session with an email sign-in link,
   **Continue with Google** or **Sign in with Microsoft**, then switch to the team.
   In **Team settings → Enterprise sign-in and provisioning → Your team sign-in**, choose
   **Attach directory account**. Use the **Directory User ID** your owner shared,
   or leave the field blank to match one eligible claim to your verified Hourmere
   email. Choose **Verify and continue**, verify your Hourmere mailbox and sign in
   at the team's identity provider. A session started through team SSO is ineligible
   even after unlinking the sign-in method. If your session predates this feature,
   sign in again so Hourmere can verify how the session started.
3. In the original browser, review the account and provider and choose
   **Confirm directory attachment**. This lets the directory suspend or remove your
   access to this team. You keep your existing membership and role. An ordinary SSO
   link or a matching email alone leaves the directory claim pending.

Only existing ordinary members can consent. Owners and admins are ineligible. A valid
invitation must be accepted first if the person still needs to join an invitation-only
team. The instance's signup and the team's admission rules still apply. The attach
control is hidden if the account already has a directory attachment or a sign-in link
to the bound provider. When a claim is unavailable, the member sees a generic refusal.
An owner or administrator can check the team's **Directory claims** list. If more than
one current entry competes for the same mailbox, ask the directory operator to correct
or retire the unintended entry. Supplying a User ID cannot resolve a conflict.

An eligible expired claim shows **Renew claim** for the owner under **Directory claims**.
Complete a separate fresh verification. Renewal creates a new 48-hour claim for the
same User and sends no invitation. Ask the member to start attachment again. An
inactive entry cannot be attached or renewed. A just-renewed claim can still expire
while provisioning or the bound provider's protocol is off. Historical claims issued
before Hourmere recorded their purpose are ineligible for this attachment and renewal flow.

## Attach an existing member through SAML

SAML directory attachment requires SCIM provisioning, SAML enabled on the instance
and an explicit owner binding to an enabled SAML provider on the same team. The
provider needs current, positively rechecked domain verification. Follow the
procedure and eligibility requirements above.

Start with an independent Hourmere session and verify your Hourmere mailbox. The SAML
provider must return a signed assertion with your stable identifier and the address
you proved through Hourmere.
Review consent and select **Confirm directory attachment** in the original browser. A
copied confirmation cannot be used in another browser. A session created by team SAML
sign-in remains ineligible even after the team sign-in method is unlinked.

## Invitations and initial sync

The invitation says it was sent by the identity provider on behalf of the team. The
verified owner who backs the invitation determines its language through their profile
preference. The audit log identifies the team's SCIM connection for invitation issuance
and cancellation by provisioning.

- Each team can queue 60 SCIM invitation emails per rolling hour and 240 per rolling
  24 hours, shared across its provisioning tokens. App invitations and resends use
  the team's existing app invitation limits and the administrator's own budget.
- If a pending, unexpired claim on another live User in the same directory already
  holds the work address, a distinct new User gets its own pending claim without an
  invitation. This also applies when the original User is inactive. Review both entries
  in the identity provider and correct or retire the unintended entry.
- The SCIM recipient cap counts requests within the team. Its defaults are five per
  hour and 20 per day for one address. App invitations count app requests across
  teams and SCIM requests from their own team. An instance-wide ceiling across
  all teams and both sources limits aggregate abuse.
  `INVITATION_GLOBAL_RECIPIENT_MULTIPLIER` sets that ceiling to four times the
  configured recipient limits by default, or 20 per hour and 80 per day.
- App and SCIM invitations share the team cap of 100 unexpired pending invitations
  and the instance-wide SMTP attempt budget. Stagger a large initial sync and
  honor the `Retry-After` header on 429 or 503. Pending capacity returns as
  invitations are accepted, canceled or expire.

## Known limitations

- Filters accept one quoted equality comparison on Users' `userName` or
  `externalId`, or on Groups' `displayName` or `externalId`. Pages have at most 100
  entries. Bulk operations, `/.search`, sorting, password changes and ETags are
  unsupported. All discovery and resource requests require a provisioning token.
- Each process limits requests to 120 per minute per source, 90 per authenticated
  credential and 120 per organization. Overlapping secrets share a credential budget.
  A 429 includes `Retry-After`. Honor it before retrying.

## Rotate and revoke

A team can have at most 10 active tokens. Rotation preserves the same provisioning
connection and resource IDs. The UI keeps the previous secret usable for one hour.
The browser-session REST operation accepts an overlap of 0–86,400 seconds. Use zero
for immediate cutover. Verify the replacement in the IdP before the old value
expires. A second rotation waits until the current overlap ends.

Revocation disables both values of a rotated token immediately. If a token may have
leaked, revoke it and create a new one. Last-use time records successful credential
authentication, which can precede a failed provisioning operation. Backups retain
only token hashes. Review restored tokens and revoke or rotate them before allowing
provisioning traffic after a restore.

## Rollback drill

1. Pause provisioning in the IdP and leave its assignments in place. Removing
   assignments before pausing can trigger deactivation or deletion. If you also
   need to freeze all new admissions, cancel outstanding invitations in Hourmere.
   Invitations with a live directory claim wait for provisioning to resume.
   Ordinary invitations can still admit members.
2. Set `SCIM_PROVISIONING_ENABLED=false` in the deployment environment and recreate
   every app and separate worker process with the same setting. With the bundled
   Compose setup, update the value in the private `.env` and run
   `./scripts/compose-up.sh -d --wait` with the same Compose overlays. Unset any
   exported value that would override `.env`. An unset or empty value enables SCIM.
   Use `true`, `1` or `on` to enable it and `false`, `0` or `off` to disable it.
   An invalid value stops startup.
3. Verify that `GET` requests to `/ServiceProviderConfig`, `/ResourceTypes`,
   `/Schemas`, `/Users` and `/Groups` relative to the SCIM base URL all return the
   same SCIM 404, with or without a previously valid bearer. Owners and admins can
   still list and revoke provisioning tokens. Creation and rotation are disabled.
4. Check a previously active and a previously suspended test member in Hourmere,
   including a mapped child team. Provisioned records, mappings, memberships and
   audit history are kept. Previously suspended members remain blocked, and stored
   mailbox admission blockers still apply. Sessions, keys and grants revoked during
   deprovisioning stay revoked. Directory-only editing restrictions on profiles
   and mapped team names may pause while the switch is off. An operator can suspend
   or detach a mapping using the offline recovery commands while SCIM is off.
5. To resume, remove the explicit off value, or set it to `true`, and recreate
   the same processes. Unrevoked provisioning tokens become usable again, subject to
   their original overlap deadlines. Revoke old tokens before re-enabling if they
   should remain unusable. Run the IdP connection and pilot checks before resuming
   its scheduled sync.

### Drill directory attachment separately

In the same pilot team, prepare an attached member, a pending claim and an eligible
expired claim to check renewal. Try each control separately, restoring it before
trying the next one. Run the drill with a team bound to an OIDC provider and repeat
it with a team bound to a SAML provider.

1. **Team binding:** As the owner, under **Team settings → Enterprise sign-in and provisioning → Directory claims**, select
   **No SSO connection selected**, save the binding and complete fresh verification.
   Verify that you cannot start an attachment, finish one that was staged before
   clearing, or renew a claim. Restoring the binding requires a new attachment attempt,
   even with the same provider. If enforcement prevents the owner from getting fresh SSO
   proof, use the existing [SSO recovery](/docs/sso#repair-a-provider-during-recovery)
   procedure first.
2. **SCIM off, bound protocol on:** Follow the SCIM rollback steps above. Verify that
   starting, confirming and renewing a claim are unavailable and that ordinary sign-in
   and linking through the bound protocol still work under the team's SSO policy.
3. **Bound protocol off, SCIM on:** For OIDC, set `SSO_OIDC_ENABLED=false`. For SAML,
   set `SSO_SAML_ENABLED=false`. Recreate the app and workers using the same procedure.
   Keep the other SSO protocol enabled to verify that its setting cannot authorize a
   claim for the disabled provider. Verify that SCIM still responds to an authorized
   provisioning request and that the disabled protocol's sign-in, linking, claim start,
   confirmation and renewal are unavailable. Enforced teams still require a current proof
   from an enabled protocol or [SSO recovery](/docs/sso#what-off-means).

After each check, verify that the attached member still has the same directory attachment,
SSO link and membership. The pending claim stays unattached, and its original expiry
keeps running. No switch renews a claim or proof. Restore the original settings and
binding, refresh **Team settings** and start a new attachment attempt. If the claim expired,
have the owner renew it first. An unspent attempt left over from an instance switch
can complete after re-enabling only while its original deadlines and all current
eligibility checks still pass.

For more detail, see [instance configuration](/docs/configuration),
[the supported protocol subset](https://github.com/hourmere/hourmere/blob/main/docs/scim.md#protocol-surface)
and the [offline mapping recovery runbook](https://github.com/hourmere/hourmere/blob/main/docs/scim.md#offline-mapping-recovery-runbook).

## 中文说明

SCIM 默认开启，自托管实例无需订阅。团队所有者在「团队设置 → 企业登录与预配 → SCIM 预配令牌」中创建令牌，
并在身份提供商的 SCIM 2.0 连接器中使用团队专属地址
`https://<hourmere-host>/scim/v2/<organization-id>`。请先用少量测试用户验证连接。
同步群组前，父团队和子团队的所有者须分别批准对同一个群组 `externalId` 的映射。

SCIM 邀请邮件以身份提供商代表团队的名义发出，语言沿用邀请所关联的已验证所有者的语言偏好。
审计日志记录发出或取消邀请的 SCIM 连接。每个团队在滚动一小时内可安排 60 封 SCIM 邀请邮件，滚动 24 小时内可安排 240 封，
团队所有预配令牌共用此额度。应用内邀请和重发使用独立的管理者额度。SCIM 邀请的收件人限额按团队计算，默认同一地址
每小时 5 封、每天 20 封。应用内邀请的收件人限额统计所有团队的应用内邀请和本团队的 SCIM 邀请。为限制滥用，
所有团队的邀请另有实例级收件人上限，由 `INVITATION_GLOBAL_RECIPIENT_MULTIPLIER` 设定，
默认为配置值的四倍，即每小时 20 封、每天 80 封。初次同步人数较多时请分批进行，遇到 429 或 503 时遵循 `Retry-After`。

如果同一目录中的另一条未退役用户记录已有尚未过期的待认领记录占用该工作邮箱，新用户会有独立的待认领记录，且不会发出邀请。
原用户处于停用状态时也适用。请在身份提供商中核对两条记录，更正或退役误建的记录。

### 通过 OIDC 关联现有成员

目录关联需要启用 SCIM 和 OIDC，并由团队所有者明确绑定本团队已启用的 OIDC 提供方。提供方的域名验证必须仍在
有效期内，且最近一次复查成功。

1. 团队所有者切换到目标团队，打开**团队设置 → 企业登录与预配 → 目录认领**。团队已有 SCIM 连接时，在**单点登录连接**中选择
   OIDC 提供方，点击**保存绑定**，在同一浏览器中重新验证身份。管理员可查看认领状态和到期时间，绑定和续期由所有者操作。
2. 成员使用邮件登录链接、**继续使用 Google** 或 **使用 Microsoft 登录**开启新的 Hourmere 会话，再切换到目标团队。
   在**团队设置 → 企业登录与预配 → 你的团队登录方式**中选择**关联目录账号**。输入所有者提供的**目录用户 ID**，或留空，使用已验证的 Hourmere 邮箱匹配唯一符合条件的认领。
   点击**验证并继续**，验证 Hourmere 邮箱，然后在团队的身份提供方登录。通过团队单点登录建立的会话即使解除登录关联，
   也无法用于目录认领。如果当前会话早于此功能上线，请重新登录，以便 Hourmere 确认会话的登录方式。
3. 在原浏览器中核对账号和提供方，点击**确认关联目录**。目录随后可以暂停或移除你在此团队的访问权限。关联会保留现有的
   成员资格和角色。普通单点登录关联完成后，目录认领仍会保持待处理。仅匹配邮箱也无法完成认领。

只有团队现有的普通成员可以同意关联，所有者和管理员不符合条件。尚未加入仅限邀请的团队时，需要先接受有效邀请。
实例注册规则和团队入组规则继续生效。已有目录关联，或已有绑定提供方的登录关联时，界面会隐藏**关联目录账号**。
成员只会看到通用的失败提示。所有者或管理员可以在**目录认领**中查看状态。若同一邮箱对应多个冲突的有效条目，
请目录管理员更正或退役误建的记录。填写目录用户 ID 无法消除冲突。

过期认领符合条件时，由所有者在**目录认领**中选择**续期认领**并单独验证身份。新认领对应同一用户，有效期为 48 小时，
不会发送邀请。续期后请成员重新开始关联。停用的目录条目无法认领或续期。关闭 SCIM 或绑定提供方使用的协议期间，认领仍会到期。
在 Hourmere 开始记录认领用途前签发的历史认领不适用此关联和续期流程。

### 通过 SAML 关联现有成员

通过 SAML 关联目录账号时，实例须启用 SCIM 和 SAML，团队所有者须明确绑定本团队已启用的 SAML 提供方。
域名验证须仍在有效期内，且最近一次复查成功。操作及资格要求同上。

请使用独立的 Hourmere 会话开始并验证邮箱。SAML 提供方须在签名断言中声明稳定的身份标识及你通过 Hourmere 验证的邮箱。请在原浏览器
核对同意内容并点击**确认关联目录**。复制确认请求到其他浏览器无法完成关联。使用团队 SAML 登录建立的会话即使解除登录关联后，
也无法用于目录认领。

目录停用成员时会暂停其受管团队访问，并撤销相关会话、API 密钥和 MCP OAuth 授权。
如果子团队所有者已将该受管成员提升为管理员，父目录对该用户的停用或删除会整体返回 403，
父子团队的状态均保持原样。子团队的审计日志会记录受管成员和访问凭证的变更。

需要回退时，先暂停身份提供商的同步，再将所有应用和后台进程的
`SCIM_PROVISIONING_ENABLED` 设为 `false` 并重建进程。验证发现、用户和群组入口都返回相同的 404。
空值与 `true`、`1`、`on` 都表示开启，`false`、`0`、`off` 表示关闭。用户、群组以及映射记录会保留，
暂停的成员仍无法访问，已撤销的凭证不会恢复。关闭期间，运维人员仍可离线暂停或解除映射。
如果还需暂停所有新成员加入，请取消未处理的邀请。关闭 SCIM 后，会完成有效目录认领的邀请须等待预配恢复，
普通邀请仍可接受。团队所有者和管理员仍可查看或撤销预配令牌，尚未撤销的令牌在重新启用后可以继续使用。

### 演练目录关联回退

在同一个测试团队中准备一位已关联成员、一条待认领记录及一条符合续期条件的过期认领。每次只调整一个开关，验证后恢复原设置，再演练下一项。
先在绑定 OIDC 提供方的测试团队演练，再在绑定 SAML 提供方的测试团队重复演练。

1. **清除团队绑定。** 所有者在**团队设置 → 企业登录与预配 → 目录认领**中选择**未选择单点登录连接**，保存并重新验证身份。验证无法发起新关联、
   确认清除前已进入确认步骤的尝试或续期认领。即使恢复同一提供方的绑定，成员也必须重新开始关联。强制单点登录导致所有者无法
   重新认证时，先按[单点登录恢复流程](/docs/sso#repair-a-provider-during-recovery)操作。
2. **关闭 SCIM，保留绑定提供方的协议。** 按上述步骤设置 `SCIM_PROVISIONING_ENABLED=false` 并重建各进程。
   验证不能发起、确认或续期目录认领，同时确认该协议的普通登录和关联仍按团队策略运行。
3. **关闭绑定提供方的协议，保留 SCIM。** OIDC 使用 `SSO_OIDC_ENABLED=false`，SAML 使用 `SSO_SAML_ENABLED=false`，
   然后重建应用及后台进程。保留另一种单点登录协议，验证它无法替已关闭的提供方授权目录认领。确认授权的 SCIM 请求仍能成功，
   已关闭协议的登录、关联以及目录认领的发起、确认和续期均不可用。强制单点登录的团队仍需要启用协议的有效凭证，
   或使用[单点登录恢复](/docs/sso#what-off-means)。

每项演练后检查已关联成员的目录关联、登录关联和成员资格均保留，待处理认领仍未关联，原到期时间继续生效。
恢复原设置与绑定后，刷新**团队设置**页面并重新开始关联；认领过期时，先请所有者续期。若只切换实例开关，恢复后仍想继续之前未用完的
尝试，必须处在原有效期内并通过所有当前检查。关停或恢复都不会延长认领或证明期限。
