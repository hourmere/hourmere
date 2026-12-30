export const bookings = {
  'Seat status': '席位状态',
  'Active seats': '有效席位',
  'Cancelled seats': '已取消席位',
  'All seats': '全部席位',
  'No seats match this filter on this page.': '本页没有符合筛选条件的席位。',
  'Attendee list pages': '参会名单分页',
  'Page {page}': '第{page}页',
  'Session attendee list': '本场参会名单',
  'Only the host and authorized team administrators can see this list. Invitees cannot see each other.':
    '仅主持人和有权限的团队管理员可查看此名单。受邀人无法看到彼此。',
  'Loading attendees…': '正在加载参会名单…',
  'Could not load the attendee list.': '无法加载参会名单。',
  '{active} of {capacity} seats booked': '已预约{active} / {capacity}个席位',
  'No attendees in this session.': '本场暂无参会者。',
  'Cancel whole session…': '取消整场…',
  'Cancel every active seat in this session? All affected invitees will be notified.':
    '取消本场所有有效席位？所有受影响的受邀人都会收到通知。',
  'Cancel whole session': '取消整场',
  'Could not cancel the session.': '无法取消本场活动。',
  'Cancel this seat': '取消此席位',
  'Only this invitee’s seat is cancelled. Other attendees keep their bookings.':
    '仅取消这位受邀人的席位。其他参会者的预约保持不变。',
  'No-shows': '未出席记录',
  'No-show': '未出席',
  'Only hosts and team administrators can see these marks. No email is sent, and scheduled follow-ups stay unchanged.':
    '这些标记仅供主持人和团队管理员查看。不会发送邮件，已安排的会后消息也不会改变。',
  'Clear no-show for {name}': '清除{name}的未出席标记',
  'Mark {name} as a no-show': '将{name}标记为未出席',
  'Clear no-show': '清除未出席标记',
  'Mark no-show': '标记为未出席',
  'Could not update the no-show mark. Refresh the booking and try again.':
    '无法更新未出席标记。请刷新预约后重试。',
  'No-show mark updated.': '未出席标记已更新。',
  'The invitee can no longer reschedule this booking online because its deadline has passed. Move it yourself instead.':
    '受邀人的在线改期截止时间已过，已无法自行改期此预约。请你直接改期。',
  'Group-seat bookings do not support reschedule requests.': '团体席位预约不支持请求改期。',
  'Use plain text with at most 2000 characters. Tabs and control characters are not allowed.':
    '请使用最多 2000 个字符的纯文本，不可包含制表符和控制字符。',
  'Waiting for the invitee to choose a new time.': '正在等待受邀人选择新时间。',
  'Ask the invitee to choose a new time': '请受邀人选择新时间',
  'The original time stays booked. The invitee can choose another time or cancel. If they do not respond within 48 hours or before the meeting starts, the original booking stays in place.':
    '原时间仍会保留。受邀人可以选择其他时间或取消预约。如果在 48 小时内或会议开始前没有回应，原预约保持不变。',
  'The request is saved. The invitee will receive an email, subject to delivery limits.':
    '请求已保存。受邀人将收到邮件，实际发送受邮件限额约束。',
  'Request reschedule': '请求改期',
  'A new request replaces any previous request for this booking.':
    '新请求会替换此预约之前的改期请求。',
  'Note to the invitee': '给受邀人的留言',
  'Plain text, up to 2000 characters. Included only in the email body.':
    '最多 2000 个字符，仅限纯文本。留言只会出现在邮件正文中。',
  'Use at most 2000 characters for your note.': '留言最多可输入 2000 个字符。',
  'Could not request a new time. {0}': '无法发送改期请求。{0}',
  'Retry the same request': '重试此请求',
  'Send request': '发送请求',
  'Export bookings as CSV': '将预约导出为 CSV',
  'Choose a start-time range of at most 366 days. Current booking filters also apply.':
    '请选择不超过 366 天的预约开始时间范围。导出时同样适用当前的筛选条件。',
  'This file contains personal data. Store and share it carefully.':
    '此文件包含个人数据。请妥善保存并谨慎分享。',
  'CSV times use {zone} and UTC.': 'CSV 中的时间使用{zone}和 UTC。',
  'Bookings starting at or after (UTC)': '预约开始时间不早于（UTC）',
  'Bookings starting before (UTC)': '预约开始时间早于（UTC）',
  'Include UTF-8 BOM for Excel': '包含 UTF-8 BOM，便于 Excel 读取',
  'Could not download CSV. Check the booking range and try again shortly.':
    '无法下载 CSV。请检查预约时间范围，稍后重试。',
  'An export is already running for your account. Wait for it to finish and try again.':
    '你的账户已有导出正在进行。请等待导出完成后重试。',
  'Download CSV': '下载 CSV',
  Imported: '已导入',
  'the original scheduling system': '原预约系统',
  'This host’s time zone is unavailable.': '无法获取此主持人的时区。',
  'Host time zone: {zone}': '主持人时区：{zone}',
  'Review and manage the meetings you host.': '查看和管理你主持的会议。',
  'Review meeting details and manage this booking.': '查看会议详情并管理此预约。',
  'My calendar copy': '我的日历副本',
  'No calendar copy was configured when this booking was created. Your invitation still arrives by email. Connecting a calendar later does not add a copy to this meeting.':
    '创建此预约时未配置日历副本。您仍会通过邮件收到邀请。之后连接日历不会为此会议新增副本。',
  'Your original calendar copy is up to date.': '您的原日历副本已更新。',
  'Your calendar copy is waiting for the ready meeting link or a calendar update.':
    '您的日历副本正在等待会议链接就绪或日历更新。',
  'Your calendar copy needs attention. The shared meeting link is unaffected; this meeting will not switch calendars.':
    '您的日历副本需要处理。共享会议链接不受影响；此会议不会改用其他日历。',
  'Google may have accepted this copy. Rechecking only looks for the existing copy and never imports another after an unknown result.':
    'Google 可能已接受此副本。重新检查只查找已有副本；结果未知时不会再次导入。',
  'Could not check or retry your calendar copy. Your booking has not been changed.':
    '无法检查或重试您的日历副本。您的预约未更改。',
  'Recheck my calendar copy': '重新检查我的日历副本',
  'Check my calendar copy status': '检查我的日历副本状态',
  ', through {0}': '，通过{0}',
  'an agent or script (API)': '代理或脚本（API）',
  'an earlier booking': '先前的预约',
  'an embedded booking page': '嵌入的预约页面',
  Answers: '回答',
  Booked: '已预约',
  'Could not load your bookings.': '无法加载你的预约。',
  'event types': '活动类型',
  'Loading bookings…': '正在加载预约…',
  No: '否',
  'No answers to extra questions.': '没有额外问题的回答。',
  'No past bookings yet.': '尚无过去的预约。',
  'No upcoming bookings.': '没有即将到来的预约。',
  'Past bookings': '过去的预约',
  'Reschedule this booking': '为此预约改期',
  'Choose a new time. The invitee and hosts will be notified.':
    '选择新的时间。系统会通知受邀人和主持人。',
  'The booking is moved to the new time.': '预约已移至新时间。',
  'The response was lost. The booking may have moved. Check your bookings before trying again.':
    '未收到响应。预约可能已改期。再次尝试前请先查看预约列表。',
  'View rescheduled booking': '查看改期后的预约',
  'Share the links of your {0} so people can book you.': '分享你的{0}，以便他人预约你。',
  'the booking page': '预约页面',
  ' ({time} there)': '（{time}，当地时间）',
  'Shown in this browser’s time zone. {0}.': '以此浏览器的时区显示。{0}。',
  'Upcoming bookings': '即将到来的预约',
  Yes: '是',
  'Cancelled bookings': '已取消的预约',
  'No cancelled bookings.': '没有已取消的预约。',
  'Search bookings': '搜索预约',
  'Invitee name or email, or event type.': '受邀人姓名或邮箱，或活动类型。',
  'No bookings match your search.': '没有符合搜索条件的预约。',
  'Try another name, email address or event type.': '请尝试其他姓名、邮箱地址或活动类型。',
  'Clear search': '清除搜索',
  'Matching bookings: {0}.': '找到{0}个符合条件的预约。',
  'Matching bookings shown: {0}. More are available.': '已显示{0}个符合条件的预约，还有更多。',
  'Clear the search to export bookings as CSV.': '清除搜索后即可将预约导出为 CSV。',
  // Booking routing answers
  'Original routing answers': '原始分流表单答案',
  'Final booking answers': '最终预约答案',
  'No routing answers were submitted.': '未提交分流表单答案。',
  // Booking CSV routing columns
  'Include routing form answers': '包含分流表单答案',
  // Microsoft Calendar booking copy updates and cancellations
  'Microsoft will ask for your account identity, continuing access and permission to read and write calendar events. Hourmere checks busy times on the calendars you select, creates private copies on your chosen booking calendar and updates or removes those copies when bookings change. Connecting is separate from signing in.':
    'Microsoft 会请求你的账户身份、持续访问权限以及读写日历事件的权限。Hourmere 会检查所选日历的忙碌时段，在你指定的预约日历中创建私密副本，并在预约变更时更新或移除这些副本。连接日历与登录是分开的操作。',
  'Hourmere could not confirm the latest change to the Outlook booking copy.':
    'Hourmere 无法确认 Outlook 预约副本的最近一次变更结果。',
  'Microsoft reported a conflict with the booking copy. Check the calendar in Outlook.':
    'Microsoft 报告预约副本存在冲突。请在 Outlook 中检查日历。',
  'Hourmere will retry syncing a booking copy.': 'Hourmere 将重试同步预约副本。',
  'A booking copy has a pending change.': '有一个预约副本的变更尚待处理。',
  // Paid booking details
  'Open payment in Stripe': '在 Stripe 中查看付款',
  // Paid booking management
  'Changes are unavailable for this paid booking. Contact your instance operator about cancellation or refunds.':
    '此付费预约暂无法变更。如需取消或退款，请联系实例管理员。',
  // Host booking series
  'Booking series': '系列预约',
  'Occurrence {ordinal} of {count}': '第{ordinal}场，共{count}场',
  'Loading booking series…': '正在加载系列预约…',
  'Could not load booking series.': '无法加载系列预约列表。',
  'No booking series in this space.': '此空间中没有系列预约。',
  'Series created {date}': '创建于{date}的系列',
  '{count} occurrences ({zone})': '共{count}场（{zone}）',
  'Booking series pages': '系列预约分页',
  'Updated separately': '已单独更新',
  'Join meeting': '加入会议',
  'Meeting link pending': '正在生成会议链接',
  'No automatic meeting link': '未能自动生成会议链接',
  'Meeting link status unavailable': '暂时无法确认会议链接状态',
  'Cancel this and following': '取消本场及后续场次',
  'Cancel all upcoming': '取消所有未开始的场次',
  'Confirm series cancellation': '确认取消系列场次',
  'Series cancellation summary': '系列取消结果',
  'Cancelled: {count}': '已取消：{count}场',
  'Unchanged: {count}': '未变更：{count}场',
  'This cancels confirmed occurrences that have not started.':
    '此操作将取消已确认且尚未开始的场次。',
  'This cancels confirmed occurrences from occurrence {ordinal} onward by series order, if they have not started.':
    '此操作将按系列顺序取消第{ordinal}场及之后已确认且尚未开始的场次。',
  'This series changed. Review the current occurrences before cancelling.':
    '此系列已变更。请查看当前场次后再取消。',
  'The cancellation result could not be confirmed. Try again to check the result.':
    '无法确认取消结果。请重试以查询结果。',
  'This series is unavailable in the current space.': '当前空间无法访问此系列预约。',
  'Could not load the booking series.': '无法加载此系列预约。',
  // Calendar replies
  Accepted: '已接受',
  Tentative: '暂定',
  'Calendar reply: {status} ({time})': '日历回复：{status}（{time}）',
  'Calendar reply: no response recorded': '日历回复：暂无回复记录',
  // Host cancellation guidance and team bookings shortcut
  'Only meetings you host are listed here.': '这里只显示你主持的会议。',
  'View all team bookings': '查看团队所有预约',
  'Only changing the time? Reschedule above or ask the invitee to choose a new time.':
    '只改时间？在上方改期或请受邀人选新时间。',
  'Only changing the time? Reschedule above.': '只改时间？请在上方改期。',
  'This time is free again. The invitee won’t be moved automatically and needs to book again.':
    '时段已空出，不自动改期。受邀人需重新预约。',
  'This seat is free again. The invitee won’t be moved automatically and needs to book again.':
    '席位已空出，不自动改期。受邀人需重新预约。',
} as const
