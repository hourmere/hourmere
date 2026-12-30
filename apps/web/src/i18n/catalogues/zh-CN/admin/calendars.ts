export const calendars = {
  'Connect CalDAV': '连接 CalDAV',
  'Reconnect CalDAV': '重新连接 CalDAV',
  'CalDAV provider': 'CalDAV 服务商',
  'Other CalDAV server': '其他 CalDAV 服务器',
  'CalDAV server URL': 'CalDAV 服务器网址',
  'CalDAV username': 'CalDAV 用户名',
  'CalDAV app password': 'CalDAV 应用专用密码',
  'CalDAV booking destination': 'CalDAV 预约写入日历',
  'Do not write new bookings': '不写入新预约',
  'Edit CalDAV credentials': '修改 CalDAV 凭证',
  'Connecting CalDAV…': '正在连接 CalDAV…',
  'Save CalDAV connection': '保存 CalDAV 连接',
  'Discover calendars': '发现日历',
  'Check {0} for conflicts': '使用{0}检查冲突',
  'Needs attention': '需要处理',
  'CalDAV connection saved. Selected calendars are synchronizing.':
    'CalDAV 连接已保存，正在同步所选日历。',
  'CalDAV stores encrypted credentials and calendar metadata. Busy-time synchronization stores times, not event titles or attendees. Booking copies contain meeting details but do not send calendar invitations.':
    'CalDAV 会存储加密凭证和日历元数据。忙碌时段同步只保存时间，不保存事件标题或参会者。预约副本包含会议详情，但不会发送日历邀请。',
  'Disconnect stops synchronization and booking updates, deletes stored credentials and local calendar data, and leaves existing events on the server. Revoke the app password with your provider separately.':
    '断开连接会停止同步及预约更新，删除已保存的凭证和本地日历数据，但保留服务器上的现有事件。请另行在服务商处撤销应用专用密码。',
  'CalDAV could not complete this request. Check your server, app password and calendar permissions, then try again. Your saved connection has not been replaced by failed discovery.':
    'CalDAV 无法完成此请求。请检查服务器、应用专用密码和日历权限后重试。发现失败不会替换已保存的连接。',
  'Use your Nextcloud DAV URL, including any installation prefix, ending in /remote.php/dav/. Use a dedicated app password. Private servers need operator configuration and verified HTTPS.':
    '请使用 Nextcloud DAV 网址，保留安装路径前缀，并以 /remote.php/dav/ 结尾。请使用专用应用密码。私有服务器需要管理员配置及有效的 HTTPS 验证。',
  'Use your full Fastmail username and an app password with calendar access. Basic plans do not support CalDAV.':
    '请使用完整的 Fastmail 用户名和具有日历权限的应用专用密码。Basic 套餐不支持 CalDAV。',
  'Choose calendars to check for conflicts and optionally one writable calendar for new bookings. Existing bookings keep their original destination.':
    '请选择用于检查冲突的日历，也可选择一个可写日历接收新预约。现有预约保留原写入目标。',
  'No event calendars were found. Check the account and server URL.':
    '未发现事件日历，请检查账号和服务器网址。',
  'Calendar permissions need review': '日历权限需要复核',
  'Selected for new bookings — review permissions': '已选为新预约写入目标，请复核权限',
  'Permissions required': '需要授权',
  'Calendar permissions need attention. Busy-time synchronization is reported separately below.':
    '日历权限需要处理。忙碌时段的同步结果会在下方单独显示。',
  'Choose {0} on the {1} authorization page. Connecting a different account will not restore this one.':
    '请在{1}授权页面选择{0}。连接其他账户不会恢复此账户。',
  'Choose the original account on the {0} authorization page.': '请在{0}授权页面选择原账户。',
  'Reconnect {0} Calendar': '重新连接{0}日历',
  'Restore calendar permissions': '恢复日历权限',
  'Retry synchronization': '重试同步',
  'Choose another booking calendar': '选择其他预约写入日历',
  'Review availability time zone': '查看可用时间的时区',
  '{0} Calendar connected. Your calendar list is ready. Review the account status below to confirm which account connected.':
    '{0}日历已连接。日历列表已就绪。请查看下方账户状态，确认实际连接的账户。',
  'Review synchronization permissions': '查看同步权限说明',
  'Unavailable for new bookings': '暂不能写入新预约',
  'Selected for new bookings — unavailable': '已选为新预约写入目标，暂不可用',
  'Calendar connection options': '日历连接选项',
  'Reconnect required': '需要重新连接',
  'Busy-time sync': '忙碌时段同步',
  'Conflict checks': '冲突检查',
  'New bookings': '新预约',
  'Not available': '暂不可用',
  '{0} selected': '已选择{0}个日历',
  'Not available — calendar list only.': '暂不支持，仅可查看日历列表。',
  'Not enabled — calendar list only.': '尚未启用，仅可查看日历列表。',
  'Paused until you reconnect this account.': '已暂停，请重新连接此账号。',
  'Unavailable on this instance.': '此实例暂不可用。',
  'Synchronization needs attention. Review the failed calendars below.':
    '同步需要处理，请查看下方同步失败的日历。',
  'Synchronization is not ready for selected calendars yet.': '所选日历的同步数据尚未就绪。',
  'No calendars selected for conflict checks.': '尚未选择用于冲突检查的日历。',
  'Latest synchronization of selected conflict calendars succeeded.':
    '所选冲突检查日历的最近一次同步已成功。',
  'Not written to this account': '不写入此账号',
  'Selected for conflict checks': '已选为冲突检查日历',
  'Not used for conflict checks': '不用于冲突检查',
  'Selected for new bookings': '已选为新预约写入目标',
  'Not a booking destination': '不写入新预约',
  'The calendar provider could not be reached. Try refreshing the calendar list again.':
    '无法连接日历服务，请重试刷新日历列表。',
  'Connecting a calendar is optional. Basic booking works without one. Set up an event type to start taking bookings.':
    '日历连接是可选的。不连接日历也能使用基础预约。设置活动类型，即可开始接受预约。',
  'Set up event types': '设置活动类型',
  'Busy times synchronized for this calendar.': '此日历的忙碌时段已同步。',
  'Disconnect deletes stored credentials and local calendar data, but leaves existing event copies in Google Calendar and does not revoke your Google grant. You can revoke access in your Google Account:':
    '“断开连接”可删除已存储的凭证和本地日历数据，但会保留 Google 日历中的现有事件副本，也不会撤销 Google 授权。你可以在 Google 账号中撤销授权：',
  'Ask your administrator to enable calendar connections.': '请联系管理员启用日历连接。',
  'Connect a calendar account to get started.': '连接日历账号以开始使用。',
  'This Google calendar uses {calendarZone}; your availability uses {scheduleZone}. Bookings land at the same moment; Google Calendar usually shows them in {calendarZone} time.':
    '此 Google 日历使用{calendarZone}时区；你的可预约时段使用{scheduleZone}时区。预约对应同一时刻；Google 日历通常以{calendarZone}时间显示。',
  'Review calendar connection options': '查看日历连接选项',
  'Access has expired or been removed. Connect this': '访问权限已过期或被移除。请重新连接此',
  'account again to restore it.': '账号以恢复访问。',
  'Booking calendar saved. New bookings use this destination; existing meetings keep theirs.':
    '预约日历已保存。新预约将使用此日历；现有会议保持原日历。',
  'Calendar list refreshed.': '日历列表已刷新。',
  'Check this calendar for conflicts': '检查此日历的冲突',
  'Write new bookings here': '将新预约写入此日历',
  'Stop writing bookings here': '停止向此日历写入预约',
  'Sync now': '立即同步',
  '{0} Calendar connected. Your calendar list is ready.': '{0}日历已连接。日历列表已就绪。',
  '{0} Calendar was not connected because you cancelled authorization.':
    '你已取消授权，因此未连接{0}日历。',
  '{0} did not grant the requested access. Connect again and allow the requested permissions.':
    '{0}未授予所需权限。请重新连接并允许请求的权限。',
  '{0} did not provide continuing access. Connect again to try again.':
    '{0}未提供持续访问权限。请重新连接后重试。',
  '{0} Calendar could not be reached. Try connecting again shortly.':
    '暂时无法连接{0}日历。请稍后重新连接。',
  '{0} Calendar disconnected. Stored credentials and local calendar data were deleted.':
    '{0}日历已断开连接。保存的凭据和本地日历数据已删除。',
  'Create a profile before choosing where new bookings are written.':
    '请先创建个人资料，再选择用于写入新预约的日历。',
  'Check your calendar settings and try again.': '请检查日历设置后重试。',
  'Choose calendar-list access or calendar synchronization.': '请选择日历列表访问或日历同步权限。',
  'This calendar connection no longer exists.': '此日历连接已不存在。',
  'This calendar is no longer available. Refresh the calendar list.':
    '此日历已不可用。请刷新日历列表。',
  'Select at most 20 conflict calendars.': '最多可选择 20 个用于检查冲突的日历。',
  'This calendar does not allow event synchronization.': '此日历不允许同步事件。',
  'Select this calendar for conflict checks before synchronizing it.':
    '请先选择此日历用于检查冲突，再进行同步。',
  'Choose an owned Google calendar and enable synchronization first.':
    '请先选择你拥有的 Google 日历并启用同步。',
  'Google Calendar could not be reached. Try again shortly.': '无法连接 Google 日历。请稍后重试。',
  'Microsoft Calendar could not be reached. Try again shortly.':
    '无法连接 Microsoft 日历。请稍后重试。',
  'Reconnect Microsoft Calendar to restore access.': '请重新连接 Microsoft 日历以恢复访问。',
  'Reconnect Microsoft Calendar and allow the requested permissions.':
    '请重新连接 Microsoft 日历并允许请求的权限。',
  'Choose calendars whose busy times block bookings, and an owned calendar for new booking events. Existing meetings keep their original calendar when you change the destination.':
    '选择用于检查忙闲冲突的日历，以及用于创建新预约事件的自有日历。更改目标日历后，现有会议仍保留在原日历中。',
  'Conflict calendar selection saved.': '冲突日历选择已保存。',
  'Connect Google Calendar': '连接 Google 日历',
  'Connect Microsoft Calendar': '连接 Microsoft 日历',
  'Connected accounts': '已连接的账号',
  'Could not connect {0} Calendar. {1}': '无法连接{0}日历。{1}',
  'Could not disconnect {0} Calendar.': '无法断开{0}日历。',
  'Create profile': '创建个人资料',
  Disconnect: '断开连接',
  'Disconnect {0}': '断开连接：{0}',
  'Disconnect {0}? This deletes stored credentials and local calendar data. You can also remove Hourmere’s access in {1} account settings.':
    '断开{0}？此操作将删除已保存的凭据和本地日历数据。你也可以在{1}账号设置中移除 Hourmere 的访问权限。',
  'Disconnect account': '断开账号连接',
  'Disconnecting…': '正在断开连接…',
  'Enable calendar synchronization': '启用日历同步',
  'Google Calendar is not configured on this Hourmere instance. Contact its administrator to enable it.':
    '此 Hourmere 实例尚未配置 Google 日历。请联系管理员启用。',
  'Google will ask for your email, calendar list and event access: to check busy times on selected calendars, and to create one private copy of each new booking on the calendar you own and select. Changing this destination affects new bookings; existing booking copies continue to be updated or cancelled on their original calendar. Automatic Google Meet adds a link only when you enable it. Busy-time synchronization stores times and event IDs, not event titles or descriptions. Connecting is optional and separate from signing in.':
    'Google 将请求你的邮箱、日历列表和事件访问权限：读取所选日历的忙闲时间来检查冲突，并在你拥有且选作写入目标的日历中，为每个新预约创建一份私有副本。更改写入目标只影响新预约；现有预约的副本仍会在原日历中更新或取消。只有启用自动 Google Meet 时才会添加会议链接。忙闲同步保存时间和事件 ID，不保存事件标题或描述。连接日历是可选的，与登录相互独立。',
  'Google Account connections': 'Google 账号连接',
  'Could not load privacy information. Try again before connecting Google Calendar.':
    '无法加载隐私信息。请重试后再连接 Google 日历。',
  'Could not load your profile. Try again before choosing where new bookings are written.':
    '无法加载个人资料。请重试后再选择用于写入新预约的日历。',
  'Last synchronized: {0}': '上次同步：{0}',
  'Loading calendars…': '正在加载日历…',
  'Microsoft Calendar is not configured on this Hourmere instance. Contact its administrator to enable it.':
    '此 Hourmere 实例尚未配置 Microsoft 日历。请联系管理员启用。',
  'No calendar accounts connected yet.': '尚未连接日历账号。',
  'No calendars found in this account.': '此账号中未找到日历。',
  'Opening Google…': '正在打开 Google…',
  'Opening Microsoft…': '正在打开 Microsoft…',
  'Refresh calendar list': '刷新日历列表',
  'Synchronizing busy times…': '正在同步忙碌时段…',
  'Sign in again, then start a new calendar connection.': '请重新登录，然后开始新的日历连接。',
  'Synchronization failed. Booking times stay unavailable until synchronization recovers.':
    '同步失败。在同步恢复之前，相关时间将保持不可预约。',
  'This connection attempt expired or was already used. Start again.':
    '此连接尝试已过期或已使用。请重新开始。',
  'This connection has calendar-list access only. Enable synchronization to use busy times and write booking events.':
    '此连接只有日历列表访问权限。启用同步后，方可检查忙闲时间和写入预约事件。',
  'Synchronization is not ready yet. Booking times stay unavailable until it completes.':
    '同步数据尚未就绪。同步完成前，相关时间将保持不可预约。',
  '{0} account': '{0}账号',
  // Microsoft Calendar conflict checks
  'Microsoft no longer lists this calendar. Booking times stay unavailable while it is selected. Refresh the calendar list or clear the selection.':
    'Microsoft 已不再列出此日历。只要它仍被选中，就无法提供可预约时段。请刷新日历列表或取消选中。',
  'Microsoft denied access to this calendar. Booking times stay unavailable until access is restored.':
    'Microsoft 拒绝访问此日历。恢复访问权限后才会提供可预约时段。',
  // Microsoft Calendar booking writeback
  'Reconnect Microsoft Calendar to allow writing new booking events.':
    '请重新连接 Microsoft 日历，以允许写入新的预约事件。',
  'Microsoft Calendar could not write to this calendar. Check its access in Outlook.':
    'Microsoft 日历无法写入此日历。请在 Outlook 中检查访问权限。',
  'Microsoft Calendar has limited requests temporarily.': 'Microsoft 日历已暂时限制请求。',
  'A booking copy needs attention.': '有一个预约副本需要处理。',
  'Choose a Microsoft calendar you own.': '请选择你拥有的 Microsoft 日历。',

  // iCloud CalDAV
  'Use your Apple Account login and an app-specific password with two-factor authentication enabled. Never enter your primary Apple Account password. Real-account compatibility has not been verified.':
    '请使用 Apple 账号登录名，并在启用双重认证后使用应用专用密码。请勿输入 Apple 账号主密码。尚未验证真实账号兼容性。',
  'Choose the iCloud preset to discover your calendars.': '请选择 iCloud 预设，以便查找你的日历。',

  // Google Calendar removal
  'This Google calendar is no longer available. Booking times stay unavailable while it is selected. Refresh the calendar list. If the calendar is still missing, clear this selection and choose a calendar again.':
    '此 Google 日历已不可用。只要它仍被选中，就无法提供可预约时段。请刷新日历列表。如果仍找不到此日历，请取消选中它并重新选择日历。',
  'This Google calendar is no longer available. Refresh the calendar list and choose a calendar again.':
    '此 Google 日历已不可用。请刷新日历列表并重新选择日历。',
  // Shorter help text
  'You can’t connect Google Calendar here right now.': '这里暂时不能连接 Google 日历。',
  'You can’t connect Microsoft Calendar here right now.': '这里暂时不能连接 Microsoft 日历。',
} as const
