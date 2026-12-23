export const ssoAccess = {
  // SSO recovery enrollment
  'This team must retain at least one recovery owner while SSO is enforced.':
    '团队启用强制单点登录时，必须保留至少一位恢复所有者。',
  // Team member single sign-on
  'Your team sign-in': '你的团队登录方式',
  'Manage how you sign in to this team. You can still use your usual sign-in for your personal space.':
    '在这里管理此团队的登录方式。你仍可用原来的方式登录个人空间。',
  'Your team sign-in settings are unavailable.': '当前无法查看你的团队登录设置。',
  'No team sign-in methods are available.': '此团队暂无可用的登录方式。',
  'Identity provider ({id})': '身份提供方（{id}）',
  'Link account ({name})': '关联账户（{name}）',
  'Unlink account ({name})': '解除关联（{name}）',
  'Link account': '关联账户',
  'Unlink account': '解除关联',
  'Link this sign-in method?': '要关联此登录方式吗？',
  'Unlink this sign-in method?': '要解除此登录方式的关联吗？',
  'Sign-in method linked.': '登录方式已关联。',
  'Sign-in method unlinked.': '登录方式已解除关联。',
  'Confirm your SSO link': '确认单点登录关联',
  'Confirm link': '确认关联',
  'Link {name} to your Hourmere account for this team?':
    '要将此团队的{name}关联到你的 Hourmere 账户吗？',
  'This SSO link request is unavailable. Start again.': '此单点登录关联请求不可用。请重新发起。',
  'Verify your Hourmere email before unlinking this sign-in method.':
    '请先验证你的 Hourmere 账户邮箱，再解除此登录方式的关联。',
  // SSO recovery
  'SSO recovery': '单点登录恢复',
  'Loading SSO recovery…': '正在加载单点登录恢复设置…',
  'Could not load SSO recovery.': '无法加载单点登录恢复设置。',
  'SSO recovery is unavailable in this team.': '此团队当前无法使用单点登录恢复。',
  'Recover access to your team': '恢复团队访问',
  'Recovery owners can verify by email to inspect SSO settings, repair a provider or stop requiring SSO. Each change needs a new verification.':
    '恢复所有者可通过邮箱验证查看单点登录设置、修复身份提供方，或关闭强制单点登录。每次更改均需重新验证。',
  'Start recovery': '开始恢复',
  'Verify again to continue recovery': '重新验证并继续恢复',
  'Could not start SSO recovery. Try again.': '无法启动单点登录恢复。请重试。',
  'Recovery verification expired. Verify by email again to continue.':
    '本次恢复验证已失效。请重新验证邮箱后继续。',
  'Could not complete this recovery action. Verify again before retrying.':
    '无法完成此恢复操作。请重新验证后再试。',
  'Repair identity providers': '修复身份提供方',
  'Save the repair, test the current revision and enable it. Verify by email again before each subsequent change.':
    '先保存修复，再测试并启用当前版本。后续每一步操作前均需重新验证邮箱。',
  'Provider saved. Verify again to test the current revision.':
    '已保存身份提供方。请重新验证邮箱，再测试当前版本。',
  'Finish the provider test in the new tab, then return here to continue.':
    '请在新标签页中完成身份提供方测试，然后返回此处继续。',
  'The current provider revision is enabled.': '已启用身份提供方的当前版本。',
  'Single sign-on is now optional for this team.': '此团队已关闭强制单点登录。',
  // SSO recovery enrollment
  'Nominate {name} for SSO recovery': '提名{name}负责单点登录恢复',
  'Nominate a recovery owner': '提名恢复所有者',
  'Nominate {name} to become a recovery owner.': '提名{name}担任恢复所有者。',
  'The nominee has 72 hours to accept using their Hourmere email.':
    '被提名者须在 72 小时内验证自己的 Hourmere 账户邮箱并接受提名。',
  'Send nomination': '发送提名',
  'Recovery nomination sent.': '恢复提名已发送。',
  'The nomination expires on {date}.': '此提名将于{date}到期。',
  'Accept recovery nomination': '接受恢复提名',
  'Accept nomination': '接受提名',
  'Use your Hourmere email to accept the nomination within 72 hours.':
    '请在 72 小时内验证你的 Hourmere 账户邮箱并接受提名。',
  'You are now a recovery owner for this team.': '你已成为此团队的恢复所有者。',
  'Switch to the nominated team, then reopen the link from your email.':
    '请先切换到发出提名的团队，再打开邮件中的链接。',
  'Loading recovery nomination…': '正在加载恢复提名…',
  'Could not load the recovery nomination.': '无法加载恢复提名。',
  'This recovery nomination is unavailable. Ask a team owner to send a new one.':
    '此恢复提名不可用。请联系团队所有者重新发送提名。',
  'Could not complete the recovery nomination. Try again.': '无法完成恢复提名。请重试。',
  // SSO recovery team discovery
  'SSO recovery for {name}': '{name}的单点登录恢复',
  'Team to recover': '要恢复的团队',
  'Choose a team': '选择团队',
  // SSO enforcement, identity links and delegation
  'Admission policy': '入组策略',
  'Just-in-time admission': '即时入组',
  'Just-in-time admission lets eligible people join through SSO and requires a verified team domain.':
    '即时入组允许符合条件的用户通过单点登录加入团队。启用前须验证团队域名。',
  'Save admission policy': '保存入组策略',
  'Admission policy saved.': '已保存入组策略。',
  'The team’s admission policy is unavailable.': '暂时无法读取此团队的入组策略。',
  'Verify a team domain before enabling just-in-time admission.':
    '请先验证团队域名，再启用即时入组。',
  'Identity links': '身份关联',
  'Identity link': '身份关联',
  'Identity link ID': '身份关联 ID',
  'Identity link retired.': '已解除身份关联。',
  'Identity links are unavailable.': '暂时无法查看身份关联。',
  'Only another team owner can retire an owner’s identity link.':
    '只有其他团队所有者才能解除所有者的身份关联。',
  'For your own link, use Your team sign-in in Team settings. To link again after retirement, sign in with your usual method and choose the provider there.':
    '如需解除自己的身份关联，请前往团队设置中的「你的团队登录方式」。解除后，可用原来的方式登录，再到这里选择身份提供方重新关联。',
  'There are no other identity links for this provider.': '此身份提供方没有其他身份关联。',
  'Verify the member’s request separately and match the exact link ID before retiring it.':
    '解除关联前，请通过其他渠道核实成员的请求，并核对身份关联 ID。',
  'Choose an identity link': '选择身份关联',
  'Retire identity link': '解除身份关联',
  'Retire this identity link?': '要解除这项身份关联吗？',
  'Could not retire this identity link.': '无法解除这项身份关联。',
  'Could not retire this identity link. Only another team owner can retire an owner’s identity link.':
    '无法解除这项身份关联。只有其他团队所有者才能解除所有者的身份关联。',
  'The member needs a verified Hourmere login email before this link can be retired.':
    '此成员须先验证其 Hourmere 登录邮箱，才能解除这项身份关联。',
  'SSO delegation': '单点登录委托',
  'Delegation changes apply to credentials in {team}. Switch teams to manage a credential from another team.':
    '你可以管理{team}的凭据委托。要管理其他团队的凭据，请先切换团队。',
  'Bind SSO delegation': '绑定单点登录委托',
  'Revoke SSO delegation': '撤销单点登录委托',
  'Revoke this SSO delegation?': '要撤销这项单点登录委托吗？',
  'SSO delegation expires {when}.': '单点登录委托将于{when}到期。',
  'SSO delegation bound.': '已绑定单点登录委托。',
  'SSO delegation revoked.': '已撤销单点登录委托。',
  'SSO delegation is unavailable for this credential.': '此凭据暂时无法使用单点登录委托。',
  'Could not verify this team’s SSO policy.': '无法确认此团队的单点登录策略。',
  'Could not change SSO delegation. Try again.': '无法更改单点登录委托，请重试。',
  'This credential or its delegation is unavailable. Check the active team and try again.':
    '此凭据或委托不可用。请确认当前团队后重试。',
  'The team’s SSO settings changed. Start again.': '团队的单点登录设置已变更，请重新操作。',
  'Link a team sign-in method in Team settings before binding a delegation.':
    '请先在团队设置中关联团队登录方式，再绑定委托。',
  'Could not verify your team sign-in settings.': '无法确认你的团队登录设置。',
  'Create a replacement': '创建替代密钥',
  // SAML recovery
  'If you are replacing signing certificates, enter the full set your identity provider uses.':
    '如需更换签名证书，请填写身份提供方使用的全部证书。',
} as const
