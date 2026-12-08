export const ssoAdmin = {
  // Native team SSO
  'Sign in with this team’s SSO to continue.': '请使用此团队的单点登录继续。',
  // SSO provider activation
  'Test this single sign-on provider’s current configuration before enabling it.':
    '启用此单点登录提供者前，请测试其当前配置。',
  'Verify a domain linked to this single sign-on provider and try again.':
    '请验证与此单点登录提供者关联的域名后重试。',
  'This team must keep at least one usable provider while single sign-on is enforced.':
    '团队启用强制单点登录时，必须保留至少一个可用的提供者。',
  // Single sign-on provider and domain setup
  'Single sign-on': '单点登录',
  'SSO domains': '单点登录域名',
  'Loading SSO settings…': '正在加载单点登录设置…',
  'SSO settings are unavailable in this team.': '当前无法访问此团队的单点登录设置。',
  'Could not load SSO settings.': '无法加载单点登录设置。',
  'These SSO settings changed. Reload before trying again.':
    '单点登录设置已更改。请重新加载后再试。',
  'Reload settings': '重新加载设置',
  'Could not save SSO settings.': '无法保存单点登录设置。',
  'Confirm your identity before changing SSO settings.': '请先验证身份，再更改单点登录设置。',
  'Could not verify this domain. Check the TXT record or generate a new challenge.':
    '无法验证此域名。请检查 TXT 记录，或生成新的验证挑战。',
  'Identity providers': '身份提供方',
  'Add provider': '添加提供方',
  'Add OIDC provider': '添加 OIDC 提供方',
  'Edit provider': '编辑提供方',
  'No identity providers yet.': '尚无身份提供方。',
  'Issuer URL': '签发者网址',
  'Client ID': '客户端 ID',
  'Client secret': '客户端密钥',
  'Replace client secret': '替换客户端密钥',
  'New client secret': '新客户端密钥',
  'Keep current secret': '保留现有密钥',
  'Endpoint overrides': '自定义端点',
  'Leave URLs blank to keep the current settings.': '将网址留空即可保留现有设置。',
  'Authorization endpoint': '授权端点',
  'Token endpoint': '令牌端点',
  'JWKS URL': 'JWKS 网址',
  'Associated domains': '关联域名',
  'Revision {revision}': '版本{revision}',
  'Retire provider': '停用并移除提供方',
  'Retire provider {name}': '停用并移除提供方“{name}”',
  'Retire this provider? This action is permanent.': '要停用并移除此提供方吗？此操作无法撤销。',
  'Retiring provider…': '正在停用并移除提供方…',
  'DNS verification': 'DNS 验证',
  'Domain name': '域名',
  'Enter the exact domain to verify. Generating a challenge for an existing domain resets its verification.':
    '请输入要验证的确切域名。为已有域名生成新挑战会重置其验证状态。',
  'Generate DNS challenge': '生成 DNS 挑战',
  'DNS TXT record': 'DNS TXT 记录',
  'Publish this TXT record in your DNS settings. The value is shown once, so copy it before dismissing this record.':
    '请在 DNS 设置中添加此 TXT 记录。记录值只显示一次，请在关闭前复制。',
  'TXT name': 'TXT 记录名称',
  'TXT value': 'TXT 记录值',
  'Copy TXT name': '复制 TXT 记录名称',
  'Copy TXT value': '复制 TXT 记录值',
  'Challenge expires at {time}.': '挑战将于{time}到期。',
  'Available domains': '可管理的域名',
  'Domains from your providers and domains added in this visit appear here.':
    '这里显示提供方已关联的域名，以及本次访问期间添加的域名。',
  'Awaiting DNS verification': '等待 DNS 验证',
  Verified: '已验证',
  'Verification unknown': '验证状态未知',
  'Verification failed': '验证失败',
  'Verify domain': '验证域名',
  'Verify domain {domain}': '验证域名“{domain}”',
  'Rotate challenge for {domain}': '为“{domain}”轮换挑战',
  'Retire domain {domain}': '停用域名“{domain}”',
  'Rotate DNS challenge?': '要轮换 DNS 挑战吗？',
  'Generate a new TXT value for {domain} and reset its verification?':
    '要为“{domain}”生成新的 TXT 记录值并重置验证状态吗？',
  'Rotate challenge': '轮换挑战',
  'Retire domain?': '要停用域名吗？',
  'Retiring {domain} ends its use for single sign-on.': '停用后，“{domain}”将无法用于单点登录。',
  'Retire domain': '停用域名',
  'Domain retired.': '域名已停用。',
  // SSO activation
  'Test provider': '测试提供方',
  'Test provider {name}': '测试提供方“{name}”',
  'Continue to identity provider': '前往身份提供方',
  'Current revision passed its test.': '当前版本已通过测试。',
  'Current revision failed its test.': '当前版本未通过测试。',
  'No test result for the current revision.': '当前版本暂无测试结果。',
  'Enable provider': '启用提供方',
  'Disable provider': '停用提供方',
  'Enable provider {name}': '启用提供方“{name}”',
  'Disable provider {name}': '停用提供方“{name}”',
  'Enable this provider?': '要启用此提供方吗？',
  'Disable this provider?': '要停用此提供方吗？',
  'Enabling provider…': '正在启用提供方…',
  'Disabling provider…': '正在停用提供方…',
  'Pass a test of this provider’s current revision before enabling it.':
    '请先测试此提供方的当前版本，通过后再启用。',
  'Verify an associated domain before enabling this provider.':
    '请先验证一个关联域名，再启用此提供方。',
  'Enable another usable OIDC provider before disabling this provider.':
    '请先启用另一个可用的 OIDC 提供方，再停用此提供方。',
  'SSO enforcement': '强制单点登录',
  'Loading SSO enforcement…': '正在加载强制单点登录设置…',
  'Could not load SSO enforcement.': '无法加载强制单点登录设置。',
  'SSO enforcement is unavailable in this team.': '当前无法访问此团队的强制单点登录设置。',
  'This team requires single sign-on.': '此团队要求使用单点登录。',
  'Single sign-on is optional for this team.': '此团队可选择使用单点登录。',
  'Require SSO': '强制使用单点登录',
  'Stop requiring SSO': '停止强制单点登录',
  'Require single sign-on for this team?': '要为此团队强制启用单点登录吗？',
  'Stop requiring single sign-on for this team?': '要停止为此团队强制启用单点登录吗？',
  'Before requiring SSO, have an owner test the OIDC draft, then enable that revision with a verified domain. A current owner must also accept recovery enrollment.':
    '强制使用单点登录前，请由团队所有者测试 OIDC 草稿，再启用通过测试且已关联验证域名的版本。还须有一位当前所有者接受恢复登记。',
  'A current owner must accept recovery enrollment before you can require SSO.':
    '须有一位当前团队所有者接受恢复登记，才能强制使用单点登录。',
  'A team owner must pass a test of the current version of an enabled OIDC provider.':
    '须由团队所有者测试已启用的 OIDC 提供方，且当前版本必须通过测试。',
  'An enabled OIDC provider with a verified domain is required.':
    '需要一个已启用且关联了已验证域名的 OIDC 提供方。',
  'Could not change the team’s SSO enforcement.': '无法更改此团队的强制单点登录设置。',
  'Verify by email': '通过邮箱验证',
  'Send verification email': '发送验证邮件',
  'Check your Hourmere email. Copy the verification link and paste it here.':
    '请查收发送到 Hourmere 账户邮箱的邮件，复制验证链接并粘贴到此处。',
  'Email verification link': '邮箱验证链接',
  'Verify email link': '验证邮箱链接',
  'Email verification complete.': '邮箱验证已完成。',
  'Verify with single sign-on': '通过单点登录验证',
  'Identity provider': '身份提供方',
  'Start SSO verification': '开始单点登录验证',
  'Open identity provider': '打开身份提供方',
  'After signing in, return to this tab and select Continue.':
    '完成登录后，请返回此标签页并选择“继续”。',
  'Could not start identity verification. Try again.': '无法开始身份验证。请重试。',
  'Could not verify that link. Check the link or request a new email.':
    '无法验证此链接。请检查链接，或重新发送验证邮件。',
  'Identity verification is unavailable.': '当前无法验证身份。',
  'This verification request expired. Start again.': '此验证请求已过期。请重新发起验证。',
  'Could not confirm your SSO sign-in. Finish signing in or start SSO verification again.':
    '无法确认单点登录。请完成登录，或重新发起单点登录验证。',
  // Single sign-on turned off by the operator
  'Single sign-on is turned off on this instance. You can review and remove existing settings, but nothing new can be added.':
    '此实例已关闭单点登录。你可以查看和移除已有设置，但无法新增。',
  // SAML provider setup and enforcement
  'Add SAML provider': '添加 SAML 提供方',
  'Identity provider entity ID': '身份提供方实体 ID',
  'SAML configuration source': 'SAML 配置来源',
  'Enter configuration manually': '手动填写配置',
  'Paste identity provider metadata': '粘贴身份提供方元数据',
  'Import metadata from a URL': '从网址导入元数据',
  'Identity provider metadata XML': '身份提供方元数据 XML',
  'Identity provider metadata URL': '身份提供方元数据网址',
  'HTTP-Redirect sign-in URL': 'HTTP-Redirect 登录网址',
  'Subject attribute': '主体属性',
  'Leave blank to use the persistent NameID.': '留空时使用持久 NameID。',
  'Signing certificates': '签名证书',
  'Signing certificate {number}': '签名证书{number}',
  'Add signing certificate': '添加签名证书',
  'Leave blank to keep saved settings. Import metadata again to replace its settings.':
    '留空可保留已保存的设置。重新导入元数据可更新相应设置。',
  'To test a rotation, use a disabled draft. Submit the full set with both old and new certificates, test the new revision, then remove the old certificate after the identity provider switches.':
    '请在已停用的草稿上测试证书轮换。提交包含新旧证书的完整列表，测试新版本，等身份提供方切换后再移除旧证书。',
  'Supply signing certificates if the metadata contains none.':
    '若元数据未包含签名证书，请单独填写。',
  'Signed assertions are required.': '必须使用已签名的断言。',
  'Download service provider metadata': '下载服务提供方元数据',
  'Check the SAML metadata, sign-in URL and signing certificates, then try again.':
    '请检查 SAML 元数据、登录网址和签名证书，然后重试。',
  'Enable another usable provider before disabling this provider.':
    '请先启用另一个可用的提供方，再停用此提供方。',
  'A team owner must pass a test of the current version of an enabled identity provider.':
    '团队所有者必须对已启用的身份提供方的当前版本完成测试。',
  'An enabled identity provider with a verified domain is required.':
    '需要一个已启用且关联了已验证域名的身份提供方。',
  'Before requiring SSO, have an owner test the identity provider draft, then enable that revision with a verified domain. A current owner must also accept recovery enrollment.':
    '强制单点登录前，请让团队所有者测试身份提供方草稿，并在关联已验证的域名后启用该版本。还须有一位现任所有者接受恢复登记。',
} as const
