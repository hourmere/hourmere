export const scim = {
  'SCIM provisioning tokens': 'SCIM 预配令牌',
  'Tokens only authorize SCIM for this organization. Keep them private.':
    '令牌仅授权访问此组织的 SCIM 服务。请妥善保管。',
  'Could not update provisioning tokens. Check the token list before trying again.':
    '无法更新预配令牌。请先查看令牌列表，再重试。',
  'New provisioning token': '新预配令牌',
  'Copy this token now. It will not be shown again after you dismiss it or leave this view.':
    '请立即复制此令牌。隐藏令牌或离开此视图后，将无法再次查看。',
  'Copy token': '复制令牌',
  'Dismiss token': '隐藏令牌',
  'Provisioning token name': '预配令牌名称',
  'Create provisioning token': '创建预配令牌',
  'Loading provisioning tokens…': '正在加载预配令牌……',
  'Could not load provisioning tokens.': '无法加载预配令牌。',
  'No provisioning tokens.': '暂无预配令牌。',
  'Previous token valid until: {date}': '旧令牌有效期至：{date}',
  'Last used: {date}': '上次使用时间：{date}',
  'Rotate token': '轮换令牌',
  'Revoke token': '撤销令牌',
  'Confirm token change': '确认令牌更改',
  'The old token will remain valid for one hour. Update your identity provider with the new token during this time. You cannot rotate again until the overlap ends.':
    '旧令牌将继续有效一小时。请在此期间将身份提供方中的令牌更新为新令牌。重叠有效期结束前无法再次轮换。',
  'Revoking this token stops access for both the current token and its previous version immediately. This cannot be undone.':
    '撤销后，当前令牌及其上一版本将立即失效。此操作不可恢复。',
  Active: '启用',
  // SCIM managed membership
  'This resource is managed by your identity provider.': '此资源由你的身份提供方管理。',
  'Managed by your identity provider': '由身份提供方管理',
  'Your identity provider suspended this membership.': '身份提供方已暂停此成员资格。',
  'A team administrator suspended this membership.': '团队管理员已暂停此成员资格。',
  'A previous team removal is blocking readmission.': '此前的团队移除操作阻止重新加入。',
  'Restore this membership in your identity provider before making this member an admin.':
    '请先在身份提供方恢复此成员资格，再将此成员设为管理员。',
  'Change your display name in your identity provider for this team.':
    '请在此团队的身份提供方中更改你的显示名称。',
  // SCIM team mappings
  'SCIM team mappings': 'SCIM 团队映射',
  'Loading SCIM team mappings…': '正在加载 SCIM 团队映射…',
  'SCIM team mappings are unavailable in this team.': '当前无法查看此团队的 SCIM 映射。',
  'Could not load SCIM team mappings.': '无法加载 SCIM 团队映射。',
  'No SCIM team mappings yet.': '暂无 SCIM 团队映射。',
  'SCIM mapping ID': 'SCIM 映射 ID',
  'Parent team ID': '父团队 ID',
  'Child team ID': '子团队 ID',
  'Group external ID': '目录组的外部 ID',
  'Directory authority suspended': '目录管理权限已暂停',
  'Awaiting directory Group': '等待创建目录组',
  'Prepare unlink request': '准备解除关联的请求',
  'This team’s ID': '当前团队 ID',
  'This team’s link generation': '当前团队的关联版本',
  'To link this team as a child, share its ID and link generation with the parent team’s owner.':
    '要将当前团队关联为子团队，请把团队 ID 和关联版本发给父团队的所有者。',
  'Prepare link request': '准备关联请求',
  'Open shared approval request': '打开共享的审批请求',
  'Child team link generation': '子团队的关联版本',
  'Enter the exact external ID supplied by the identity provider.':
    '请输入身份提供方给出的外部 ID，保持大小写一致。',
  'Review request': '查看请求',
  'Shared approval request': '共享的审批请求',
  'Review SCIM link request': '核对 SCIM 关联请求',
  'Review SCIM unlink request': '核对解除 SCIM 关联的请求',
  'Directory connection ID': '目录连接 ID',
  'Linking allows this directory to manage the child team’s name and directory-managed members, retire the Group, and remove memberships it manages.':
    '关联后，此目录可以管理子团队的名称和来自目录的成员资格，也可以停用目录组并移除由它管理的成员资格。',
  'Detaching ends directory authority for this mapping and removes any memberships it manages.':
    '解除关联会终止此映射的目录管理权限，并移除由此映射管理的成员资格。',
  'Confirm your identity to approve this SCIM mapping request.':
    '请验证身份以批准此 SCIM 映射请求。',
  'Shareable approval request': '可共享的审批请求',
  'Send this exact request privately to the other team’s owner. Each owner approves from their own team.':
    '请私下将这份请求原样发给另一团队的所有者。双方所有者需各自在自己的团队中批准。',
  'Copy approval request': '复制审批请求',
  'Approve for this team': '代表当前团队批准',
  'Apply link': '确认关联',
  'Apply unlink': '确认解除关联',
  'Check the team IDs, link generation, and Group external ID.':
    '请核对团队 ID、关联版本和目录组的外部 ID。',
  'Check that the approval request is complete and includes this team.':
    '请确认审批请求完整，并且包含当前团队。',
  'This link conflicts with current team mappings. Check the team details and prepare a new request.':
    '此关联与当前的团队映射冲突。请核对团队信息，然后准备新请求。',
  'The child team must resolve its managed memberships before detaching this mapping.':
    '子团队须先处理由此映射管理的成员资格，才能解除关联。',
  'Could not apply this request. Both owners must approve the same request before their verification expires.':
    '无法执行此请求。双方所有者必须在各自的身份验证有效期内批准同一份请求。',
  'Could not record your approval. Verify your identity and try again.':
    '无法记录你的批准。请验证身份后重试。',
  'Could not update SCIM team mappings. Check the mapping list before trying again.':
    '无法更新 SCIM 团队映射。请先查看映射列表，再重试。',
  'Your approval is recorded. Either approving owner can apply the request once both have approved.':
    '已记录你的批准。双方都批准后，任一方所有者均可执行此请求。',
  'SCIM team mapping linked.': '已建立 SCIM 团队关联。',
  'SCIM team mapping detached.': '已解除 SCIM 团队关联。',
  // SCIM provisioning
  'SCIM provisioning is disabled on this instance.': '此实例已禁用 SCIM 预配。',
  // SCIM invitation attribution
  'SCIM connection': 'SCIM 连接',
  // Directory claim browser settings
  'Directory claims': '目录认领',
  'Loading directory claims…': '正在加载目录认领…',
  'Directory claim settings are unavailable in this team.': '此团队的目录认领设置不可用。',
  'Could not load directory claims.': '无法加载目录认领。',
  'Could not change directory claim settings. Refresh and try again.':
    '无法更改目录认领设置。请刷新后重试。',
  'Current SSO connection': '当前单点登录连接',
  'Directory binding unavailable': '目录绑定不可用',
  'No SSO connection selected': '未选择单点登录连接',
  'SSO connection': '单点登录连接',
  'Save binding': '保存绑定',
  'Directory binding saved.': '目录绑定已保存。',
  'Confirm your identity to change directory claim settings.': '请验证身份后更改目录认领设置。',
  'No directory claims on this page.': '此页没有目录认领。',
  'Directory User ID': '目录用户 ID',
  'Claim status': '认领状态',
  'Claim expiry': '认领到期时间',
  'Claim status unavailable': '认领状态不可用',
  'Related directory User IDs': '相关目录用户 ID',
  'Awaiting member confirmation': '等待成员确认',
  'Role ineligible': '角色不符合条件',
  'Awaiting invitation acceptance': '等待接受邀请',
  'Resolve duplicate invitations': '处理重复邀请',
  'Replace invitation': '更换邀请',
  'Competing directory entries': '目录条目存在冲突',
  'Claim expired': '认领已过期',
  'Claim invalidated': '认领已失效',
  'Directory record retired': '目录记录已退役',
  'Directory account attached': '目录账号已关联',
  'Directory record inactive': '目录记录未启用',
  'Claim pending': '认领待处理',
  'Review team invitations': '查看团队邀请',
  'Review team members': '查看团队成员',
  'Share the directory User ID with the member so they can review their team sign-in settings.':
    '请将目录用户 ID 提供给成员，以便他们检查团队登录设置。',
  'Select an available SSO connection before sharing the directory User ID.':
    '请先选择可用的单点登录连接，再共享目录用户 ID。',
  'Ask your directory operator to review the related entries.': '请目录管理员检查相关条目。',
  'Renew claim for {id}': '续期认领（{id}）',
  'Renew claim': '续期认领',
  'Ask a team owner to renew this claim.': '请团队所有者续期此认领。',
  'Directory claim renewed.': '目录认领已续期。',
  'Attach directory account': '关联目录账号',
  'After you attach your directory account, your directory can suspend or remove your access to this team.':
    '关联目录账号后，目录可以暂停或移除你的团队访问权限。',
  'Use the ID supplied by your team owner, or leave it blank to use your verified Hourmere email.':
    '请输入团队所有者提供的 ID，或留空以使用已验证的 Hourmere 邮箱。',
  'Verify and continue': '验证并继续',
  'Verify your Hourmere email to attach your directory account.':
    '请验证 Hourmere 邮箱以关联目录账号。',
  'Confirm your directory attachment': '确认目录关联',
  'Attach the directory record verified for {email} using {name}? Your directory can suspend or remove your access to this team.':
    '要通过 {name} 关联已为 {email} 验证的目录记录吗？目录可以暂停或移除你的团队访问权限。',
  'Confirm directory attachment': '确认关联目录',
  'This directory attachment could not be completed. Start again.':
    '无法完成目录关联。请重新开始。',
  'Directory account attached.': '目录账号已关联。',
  'Review team members and invitations for the next step.':
    '请查看团队成员和邀请，确认下一步操作。',
  'Ask your directory operator to review this entry.': '请目录管理员检查此条目。',
  'Ask your directory operator to check for a current record.': '请目录管理员检查是否有当前记录。',
  'Review the SSO connection and ask your directory operator to check this entry.':
    '请检查单点登录连接，并请目录管理员检查此条目。',
  'Ask a team owner to select an available SSO connection.': '请团队所有者选择可用的单点登录连接。',
} as const
