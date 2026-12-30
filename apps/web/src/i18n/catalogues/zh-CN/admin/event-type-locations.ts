export const eventTypeLocations = {
  'Location options': '地点选项',
  'Default location': '默认地点',
  'Location label': '地点名称',
  'Add location option': '添加地点选项',
  'Remove location option': '移除地点选项',
  'Move location up': '上移地点',
  'Move location down': '下移地点',
  'Choose each location type only once.': '每种地点类型只能选择一次。',
  'Invitee provides a phone number': '由受邀人提供电话号码',
  'Location options and conferencing': '地点选项与视频会议',
  '{0} location options are configured. Manage them through REST, MCP or CLI. Saving other fields keeps these options.':
    '已配置{0}个地点选项。请通过 REST、MCP 或 CLI 管理。保存其他字段会保留这些选项。',
  'The saved location options cannot be changed here. Keep the location unchanged and try again.':
    '无法在此处更改已保存的地点选项。请保留原地点后重试。',
  'Choose the meeting organizer from the required hosts.': '请从必需主持人中选择会议组织者。',
  'Meeting organizer': '会议组织者',
  'Choose an organizer': '选择组织者',
  'Selected organizer: load the member pages to check': '已选组织者：请加载成员页面核对',
  'Choose one required host to create the Meet link. Existing bookings keep their organizer, invitation identity and original calendars.':
    '请选择一位必需主持人创建 Meet 链接。已有预约将保留原组织者、邀请身份和原日历。',
  'The assigned available host creates the Meet link. Only pool members with an eligible Google calendar can receive new bookings.':
    '实际分配的可用主持人创建 Meet 链接。只有具备符合条件的 Google 日历的池成员才能接收新预约。',
  'The organizer needs an owned, Meet-capable Google calendar. Other hosts can receive invitations without connecting a calendar. Configured Google calendars get ordinary copies after the link is ready.':
    '组织者需要拥有支持 Meet 的 Google 日历。其他主持人无需连接日历也可接收邀请；已配置的 Google 日历将在链接就绪后获得普通副本。',
  'Enter an http or https link of up to 2000 characters.':
    '请输入 http 或 https 链接，最多 2000 个字符。',
  'Other video or meeting link': '其他视频或会议链接',
  'Phone number': '电话号码',
  'Create a unique Zoom meeting for each booking': '为每次预约创建独立的 Zoom 会议',
  'Choose your own authorized meetings account. Final invitations wait for the link. A Google calendar is optional.':
    '请选择自己已授权会议权限的账号。链接生成后才会发送最终邀请，无需连接 Google 日历。',
  'Zoom meetings account': 'Zoom 会议账号',
  'Choose your own authorized Zoom meetings account.': '请选择自己已授权会议权限的 Zoom 账号。',
  'Choose an account': '选择账号',
  'Saved account — unavailable for a new selection': '已保存的账号，目前无法重新选择',
  'No active Zoom meetings account is available. Authorize meeting permissions in Conference accounts first.':
    '没有可用的已启用 Zoom 会议账号。请先在会议账号页面授予会议权限。',
  // Microsoft Teams meeting locations
  'Microsoft Teams requires individual scheduling with one host.':
    'Microsoft Teams 仅支持由一位主持人负责的独立排期。',
  'Could not verify Microsoft Teams availability for the host.':
    '暂时无法确认主持人能否使用 Microsoft Teams。',
  'Checking Microsoft Teams availability…': '正在检查 Microsoft Teams 是否可用…',
  'Microsoft Calendar is unavailable on this instance.': '此实例无法使用 Microsoft 日历。',
  'Connect a Microsoft 365 work or school calendar and select it for booking write-back.':
    '请连接 Microsoft 365 工作或学校账户的日历，并选作预约写入目标。',
  'Reconnect Microsoft Calendar and allow calendar event writes to use Teams.':
    '请重新连接 Microsoft 日历并授予日历活动写入权限，以使用 Teams。',
  'The host needs a Microsoft 365 work or school calendar selected for booking write-back.':
    '主持人需将 Microsoft 365 工作或学校账户的日历选作预约写入目标。',
  'Microsoft Teams creates a meeting link for each booking on the host’s Microsoft 365 work or school calendar.':
    'Microsoft Teams 会在主持人的 Microsoft 365 工作或学校日历中为每次预约创建会议链接。',
  'Remove a location option before adding another.': '请移除一个地点选项后再添加。',
  'Open host booking details': '打开主持人预约详情',
  'Microsoft Teams (needs a Microsoft 365 calendar)': 'Microsoft Teams（需要 Microsoft 365 日历）',
} as const
