export const apiKeys = {
  Scope: '权限范围',
  'Bookings (read/write)': '预约读写',
  'Read only': '只读',
  'Bookings — recommended for AI agents': '预约读写（推荐用于 AI 智能体）',
  'Read — analytics and reporting': '只读（用于分析和报表）',
  'Full account access': '账户完整访问权限',
  'Unknown scope': '权限范围未知',
  'View event types, available times and bookings you can access. Create, reschedule or cancel bookings, and retry their conference or your calendar copy. Cannot change settings or read analytics, raw schedules or integration accounts.':
    '查看你有权访问的活动类型、可预约时段和预约。创建、改期或取消预约，以及重试预约的会议或你自己的日历副本。无法修改设置，也无法读取统计、原始时间表或集成账户。',
  'Read data you can access, including bookings and attendee details, schedules, analytics and integration metadata. Cannot create, change or cancel bookings, or change settings.':
    '读取你有权访问的数据，包括预约和参会人详情、时间表、统计和集成元数据。无法创建、修改或取消预约，也无法修改设置。',
  'Use all operations available to API keys with your permissions. This includes changing settings and cancelling bookings. Only choose this for a client you trust with full account access.':
    '在你的权限内执行 API 密钥支持的所有操作，包括修改设置和取消预约。请仅为你信任、可以授予账户完整访问权限的客户端选择此范围。',
  'Your agent can view event types, available times and bookings you can access, including attendee details and answers. It can create, reschedule or cancel bookings and retry their conference or your calendar copy. It cannot change settings or read analytics, raw schedules or integration accounts.':
    '你的智能体可以查看你有权访问的活动类型、可预约时段和预约，包括参会人详情和回答。它可以创建、改期或取消预约，以及重试预约的会议或你自己的日历副本。它无法修改设置，也无法读取统计、原始时间表或集成账户。',
  'Your agent can read data you can access, including bookings, attendee details, schedules and analytics through the API. MCP offers the permitted read tools. It cannot create, change or cancel bookings, or change settings.':
    '你的智能体可以通过 API 读取你有权访问的数据，包括预约、参会人详情、时间表和统计。MCP 提供此范围允许的读取工具。它无法创建、修改或取消预约，也无法修改设置。',
  'Your agent can use every MCP tool and all API operations available to API keys with your permissions, including changing settings and cancelling bookings. Browser-only actions, including managing API keys, still require you to sign in.':
    '你的智能体可以在你的权限内使用所有 MCP 工具和 API 密钥支持的所有 API 操作，包括修改设置和取消预约。管理 API 密钥等仅限浏览器的操作仍需你登录后进行。',
  'API keys let AI agents and scripts use Hourmere for you. Each key acts in one organization, limited by its scope and your permissions. Treat it like a password.':
    'API 密钥让 AI 智能体和脚本代你使用 Hourmere。每个密钥作用于一个组织，受其权限范围和你的权限限制。请像保护密码一样妥善保管密钥。',
  'Scope cannot be changed after creation. To change it, create a new key and revoke the old one.':
    '密钥创建后无法修改权限范围。如需更改，请创建新密钥并撤销旧密钥。',
  'Review the scope and expiration, create and test the new key, then revoke the old one.':
    '请检查权限范围和到期时间，创建并测试新密钥，然后撤销旧密钥。',
  'Create a replacement for {0}': '为{0}创建替代密钥',
  'Cancel replacement': '取消替换',
  ' (replacement)': '（替换）',
  'Replacement expires: {0}': '替代密钥到期时间：{0}',
  'After testing the new key, revoke the old key “{0}” ({1}).':
    '测试新密钥后，请撤销旧密钥“{0}”（{1}）。',
  'Switch to this key’s organization to create a replacement.':
    '请切换到此密钥的所属组织，再创建替代密钥。',
  'Save your new key before creating another replacement.': '请先保存新密钥，再创建其他替代密钥。',
  'Wait until key creation finishes before creating a replacement.':
    '请等待密钥创建完成，再创建替代密钥。',
  'This key’s scope is unavailable. Revoke it and create a new key.':
    '无法确认此密钥的权限范围。请撤销此密钥并创建新密钥。',
  'Scope: {scope}': '权限范围：{scope}',
  'This API key does not allow this operation.': '此 API 密钥不允许执行这项操作。',
  'API key scope cannot be changed; create a replacement key.':
    'API 密钥的权限范围无法修改；请创建新密钥来替换。',
  'Use a browser session without an Authorization header.':
    '请使用浏览器登录会话，并移除 Authorization 请求头。',
  'Check the API key organization and scope.': '请检查 API 密钥的所属组织和权限范围。',
  'Use this key with MCP': '使用此密钥连接 MCP',
  'Loading MCP configuration…': '正在加载 MCP 配置……',
  'Could not load MCP configuration.': '无法加载 MCP 配置。',
  'MCP client JSON': 'MCP 客户端 JSON 配置',
  'Copy MCP JSON': '复制 MCP JSON 配置',
  'Claude Code command': 'Claude Code 命令',
  'Copy Claude command': '复制 Claude 命令',
  'Use the JSON in a client that supports remote MCP servers with HTTP headers, or run the Claude Code command. Configuration keys may vary by client.':
    '将 JSON 配置粘贴到支持通过 HTTP 请求头连接远程 MCP 服务器的客户端，或运行 Claude Code 命令。不同客户端的配置字段可能有所不同。',
  'API key usage command': 'API 密钥使用命令',
  'New API key test command': '新 API 密钥测试命令',
  'Connect an AI app from its MCP settings, or use an API key.':
    '在 AI 应用的 MCP 设置中连接，或使用 API 密钥。',
  'Manage API keys': '管理 API 密钥',
  'Create your first key': '创建第一个密钥',
  'Give the key a name above, then choose Create key.': '在上方为密钥命名，然后选择“创建密钥”。',
  ', your personal organization': '（你的个人组织）',
  '”? Anything using it stops working at once. This cannot be undone.':
    '”？使用此密钥的应用会立即失效，且无法撤销。',
  Actions: '操作',
  'AI apps connected through MCP OAuth. Revoking access stops new requests immediately; completed bookings remain.':
    '通过 MCP OAuth 连接的 AI 应用。撤销访问后，新请求会立即被拒绝；已完成的预约会保留。',
  'Allow access': '允许访问',
  'An organization you have left': '已退出的组织',
  'API keys let AI agents and scripts use Hourmere for you, through the same API as this app. Each key acts in one organization and can do anything you can do there, so treat it like a password.':
    'API 密钥允许 AI 代理和脚本通过与本应用相同的 API 代表你使用 Hourmere。每个密钥在一个组织中生效，拥有你在该组织中的全部操作权限，请像密码一样保管。',
  'Approve connection': '批准连接',
  'Check that it works:': '检查是否可用：',
  'Checking the connection request…': '正在检查连接请求…',
  'Choose an organization': '选择组织',
  'Connect an AI app': '连接 AI 应用',
  Continue: '继续',
  'Continuing…': '正在继续…',
  'Copy command': '复制命令',
  'Copy key': '复制密钥',
  'Copy your new key “{name}”': '复制新密钥“{name}”',
  "Could not create the key: you can't create keys in {0}.":
    '无法创建密钥：你不能在{0}中创建密钥。',
  'Could not create the key. {0}': '无法创建密钥。{0}',
  'Could not load your keys.': '无法加载你的密钥。',
  'Could not revoke the key. {0}': '无法撤销密钥。{0}',
  'Create a key': '创建密钥',
  'Create key': '创建密钥',
  Created: '创建时间',
  'Creating…': '正在创建…',
  Deny: '拒绝',
  Expired: '已过期',
  Expires: '到期时间',
  'I’ve saved my key': '我已保存密钥',
  'In 1 year': '1 年后',
  'In 30 days': '30 天后',
  'In 90 days': '90 天后',
  'It can stay connected after you sign out, for up to 30 days from its original approval. Refreshing does not extend that time. Leaving the organization or revoking access in Connected apps stops the connection immediately.':
    '此应用可在你退出登录后继续连接，最长为首次批准起的 30 天。刷新令牌不会延长此期限。离开组织或在“已连接的应用”中撤销访问会立即终止连接。',
  'Last used': '上次使用',
  'Loading keys…': '正在加载密钥…',
  Name: '名称',
  Never: '永不到期',
  'Never used': '从未使用',
  'New API key': '新 API 密钥',
  'No connected apps.': '没有已连接的应用。',
  'Only approve apps you trust. The app name and return address are supplied by the app.':
    '仅批准你信任的应用。应用名称和返回地址均由该应用提供。',
  'OpenAPI document': 'OpenAPI 文档',
  Organization: '组织',
  'Organization to connect': '要连接的组织',
  'Organization:': '组织：',
  'Personal organization': '个人组织',
  'Return address:': '返回地址：',
  Revoke: '撤销',
  'Revoke “': '撤销“',
  'Revoke {0}': '撤销{0}',
  'Revoke access': '撤销访问',
  'Revoke key': '撤销密钥',
  'Revoked “{0}”.': '已撤销“{0}”。',
  'Revoking…': '正在撤销…',
  'Send the key as a bearer token. For example, this shows which account and organization a key acts for:':
    '将密钥作为 Bearer 令牌发送。例如，以下命令可查看密钥代表的账号和组织：',
  'Store it somewhere safe, such as a password manager or your agent’s secret settings. If you lose it, revoke it and create a new one.':
    '请将密钥保存在安全的地方，例如密码管理器或代理的密钥设置中。若密钥丢失，请撤销并创建新密钥。',
  'The API is described in its': 'API 说明参见',
  'The key will act in': '密钥将作用于',
  'This app can use MCP tools with your permissions in this organization: view event types and availability, and create, view, reschedule or cancel bookings. It receives booking details, including attendee information and answers. It cannot manage your account or API keys.':
    '此应用可在该组织中以你的权限使用 MCP 工具：查看活动类型和可用时间，以及创建、查看、改期或取消预约。应用将收到预约详情，包括参会人信息和回答。它无法管理你的账号或 API 密钥。',
  'This connection attempt was interrupted. Restart it from your AI app.':
    '此连接尝试被中断。请从 AI 应用重新开始。',
  Unnamed: '未命名',
  'Using a key': '使用密钥',
  'wants to connect to Hourmere.': '希望连接至 Hourmere。',
  'Where the key will be used, e.g. “Claude Desktop”.': '密钥的使用位置，例如“Claude Desktop”。',
  'You have no API keys yet.': '你尚无 API 密钥。',
  'You won’t be able to see this key again.': '你将无法再次查看此密钥。',
  'Your keys': '你的密钥',
} as const
