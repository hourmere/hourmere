// Public/shared UI messages. Admin messages live in a lazy catalog.
export const common = {
  'meetingPoll.title': '会议投票',
  'meetingPoll.unavailable': '此投票不可用。',
  'meetingPoll.unavailableHelp': '请打开邀请中的原始链接，或联系组织者。',
  'meetingPoll.loading': '正在加载投票…',
  'meetingPoll.loadError': '无法加载此投票。请稍后重试。',
  'meetingPoll.retry': '重试',
  'meetingPoll.name': '你的姓名',
  'meetingPoll.email': '电子邮箱',
  'meetingPoll.timeZone': '时区',
  'meetingPoll.enroll': '发送验证邮件',
  'meetingPoll.checkEmail': '请检查邮箱',
  'meetingPoll.checkEmailHelp':
    '如果符合条件，你将收到用于继续操作的链接。请检查收件箱和垃圾邮件文件夹。',
  'meetingPoll.verify': '验证我的邮箱',
  'meetingPoll.verifyHelp': '请确认邮箱以继续。打开此页面不会自动投票。',
  'meetingPoll.recover': '找回访问链接',
  'meetingPoll.pollId': '投票 ID',
  'meetingPoll.recoverSubmit': '发送访问邮件',
  'meetingPoll.yes': '可以',
  'meetingPoll.ifNeedBe': '必要时可以',
  'meetingPoll.no': '不可以',
  'meetingPoll.consent': '我同意在入选后参加会议，并向组织者提供我的答案。',
  'meetingPoll.selectionHelp':
    '组织者可能只选择部分投票者参加。指定的预约人可以管理整场会议，日历邀请可能向参会者展示其他参会者。',
  'meetingPoll.save': '保存选票',
  'meetingPoll.saving': '正在保存…',
  'meetingPoll.saved': '你的选票已保存。',
  'meetingPoll.changed': '你的修改已保存。',
  'meetingPoll.withdraw': '撤回我的选票',
  'meetingPoll.withdrawn': '你的选票已撤回，答案已移除，投票邮件已停止发送。',
  'meetingPoll.reactivate': '提交新选票',
  'meetingPoll.private':
    '只有组织者及有权管理的人员可以查看你的身份和答案。其他投票者无法查看你的选票。',
  'meetingPoll.aggregate':
    '已验证的投票者可以查看每个选项的汇总票数。人数较少时，汇总可能透露他人的选择。你的身份和答案仅向组织者及有权管理的人员展示。',
  'meetingPoll.deadline': '投票截止时间：{date}',
  'meetingPoll.closed': '投票已关闭。你可以查看之前的答案。',
  'meetingPoll.scheduled': '会议时间已选定，投票已关闭。',
  'meetingPoll.canceled': '此投票已结束，无法继续投票。',
  'meetingPoll.chosen': '已选时间',
  'meetingPoll.rateLimited': '请求过于频繁。请稍后重试。',
  'meetingPoll.invalid': '请检查填写的内容，然后重试。',
  'meetingPoll.full': '此投票名额已满。你仍可找回已有链接。',
  'meetingPoll.stale': '你的选票已在其他地方修改。请重新加载并核对后再保存。',
  'meetingPoll.uncertain': '无法确认此修改是否成功。请重新加载选票后再尝试。',
  'meetingPoll.reload': '重新加载选票',
  'meetingPoll.optOutTitle': '停止投票提醒',
  'meetingPoll.optOutHelp': '确认后将停止此投票的提醒，不会撤回你的选票。',
  'meetingPoll.optOut': '停止提醒',
  'meetingPoll.optedOut': '此投票的提醒已停止。',
  'meetingPoll.optionsOne': '{count}个时间选项',
  'meetingPoll.optionsOther': '{count}个时间选项',
  'meetingPoll.countYes': '可以：{count}',
  'meetingPoll.countIfNeedBe': '必要时可以：{count}',
  'meetingPoll.countNo': '不可以：{count}',
  'meetingPoll.required': '必填',
  'No location has been specified. Contact the host for meeting details.':
    '尚未指定会议地点。请联系主持人了解会议详情。',
  '{count} seat left': '剩余{count}个名额',
  '{count} seats left': '剩余{count}个名额',
  'I agree to SMS booking reminders. Reply STOP to opt out. Message and data rates may apply.':
    '我同意接收预约短信提醒。回复 STOP 退订。可能产生短信和数据费用。',
  'Meeting location': '会议地点',
  'Your phone number': '你的电话号码',
  'Choose one of the available locations.': '请选择一个可用的会议地点。',
  'Enter + and 7–15 digits in total, including the country code. Spaces, parentheses, dots and hyphens are allowed.':
    '请输入以 + 开头、共 7–15 位数字（含国家代码）的号码，可包含空格、括号、点和连字符。',
  'This request has expired or changed. Reload your booking to choose what to do next.':
    '此请求已过期或发生变更。请重新加载预约，再选择下一步操作。',
  'Your host has asked you to choose a new time. The original booking stays in place until you reschedule or cancel.':
    '主持人请你选择新时间。在你改期或取消前，原预约仍然有效。',
  'This request to choose a new time has expired. Your booking stays at its original time.':
    '此改期请求已过期。你的预约仍保持原定时间。',
  'Your host has sent a newer request to choose a new time, which replaces this one.':
    '主持人已发送新的改期请求，取代了此请求。',
  'This booking has already been moved to a new time, so this request is closed.':
    '此预约已改到新的时间，因此此请求已关闭。',
  'This waitlist is full (100 entries). Please check available times later.':
    '此候补名单已满（100 人）。请稍后查看可预约时间。',
  'Waitlist email is unavailable. Please contact the host.': '候补邮件暂不可用。请联系主持人。',
  'This imported booking is read-only and managed in the original system.':
    '此导入预约为只读记录，请在原系统中管理。',
  'This location is unavailable. Contact the host to book.':
    '此地点暂时无法预约。请联系主持人安排预约。',
  'The host or the team’s owners and admins can see your email, name and requested period.':
    '主持人或团队所有者和管理员可以查看你的邮箱、姓名和期望时段。',
  '{count} second': '{count}秒',
  '{count} seconds': '{count}秒',
  '{count} minute': '{count}分钟',
  '{count} minutes': '{count}分钟',
  '{count} hour': '{count}小时',
  '{count} hours': '{count}小时',

  'To join the waitlist, choose the default meeting length ({duration}).':
    '若要加入候补名单，请选择默认时长（{duration}）。',
  'Join the waitlist': '加入候补名单',
  'No available times in this period.': '这段时间内没有可约时段。',
  'If a time opens, everyone eligible may be notified. Nothing is reserved; the first successful booking wins.':
    '有空位时，所有符合条件的人都可能收到通知。我们不会预留时段，先成功预约者获得该时段。',
  'From {start} to {end} ({timeZone})': '从{start}至{end}（{timeZone}）',
  'You can stay on the waitlist until {date}. Unconfirmed requests expire after 24 hours.':
    '候补截止时间为{date}。未确认的申请会在 24 小时后失效。',
  'I agree to receive waitlist emails for this period. I can leave using the link in any waitlist email.':
    '我同意接收这段时间的候补邮件，并可通过任一候补邮件中的链接退出。',
  'Leaving clears your contact details. We keep hashed (non-readable) records for 2 days to prevent abuse and for up to 64 days to avoid repeat notifications.':
    '退出后会清除你的联系信息。为防止滥用，我们会保留经哈希处理、无法还原的记录 2 天；为避免重复通知，此类记录最多会保留 64 天。',
  'Check your email to confirm': '请查收邮件并确认',
  'If your request can be accepted, we will send a confirmation link. Sending limits may prevent delivery. Submitting the join form again does not resend the confirmation email.':
    '如果申请可受理，我们会发送确认链接。发送限制可能导致邮件无法送达。再次提交加入候补名单的表单不会重发确认邮件。',
  'Resend confirmation email': '重发确认邮件',
  'Confirmation email requested. Check your email; sending limits may prevent delivery.':
    '已请求发送确认邮件。请查收邮件；邮件可能因发送限制而无法送达。',
  'Agree to receive waitlist emails before joining.': '请先同意接收候补邮件，再加入名单。',
  'The waitlist is unavailable for this period. Check available times and try again.':
    '这段时间暂时无法加入候补名单。请查看可约时段后重试。',
  'Joining…': '正在加入……',
  'Sending…': '正在发送……',
  'We could not use the time details in this link. Please choose a time.':
    '无法使用此链接中的时间信息。请选择时间。',
  'This meeting length is no longer offered. Please choose a time again.':
    '此会议时长已不再提供。请重新选择时间。',
  'Checking the suggested time…': '正在检查建议的时间……',
  'The suggested time is selected. Review the details and confirm your booking.':
    '已选中建议时间。请核对详情并确认预约。',
  'We could not check this time. Please try again.': '无法检查此时间。请重试。',
  'These suggestions have expired. Check the currently available times.':
    '这些建议时段已过期，请查看当前可约时间。',
  'If you are still on the waitlist, you can keep waiting until your original deadline. No time is reserved.':
    '如果你仍在候补名单中，可以继续等待，直至原定截止时间。我们不会为你预留时段。',
  'This booking link is unavailable': '此预约链接不可用',
  'Contact the host for a new booking link.': '请联系主持人，获取新的预约链接。',
  'These details were filled in for convenience. You can change them.':
    '这些信息已预先填写，方便你预约。你可以自行修改。',
  'Your team context changed. Reload before making changes.':
    '你的团队上下文已改变。请重新加载后再进行修改。',
  '{count} min': '{count}分钟',
  '{count} h': '{count}小时',
  '{count} day': '{count}天',
  '{count} days': '{count}天',

  'This booking has been rescheduled the maximum number of times. Contact the host to change it again.':
    '此预约已达到改期次数上限。如需再次改期，请联系主持人。',
  'You can reschedule this booking online until {date} at {time}.':
    '你可以在{date} {time}之前在线改期此预约。',
  'You can cancel this booking online until {date} at {time}.':
    '你可以在{date} {time}之前在线取消此预约。',
  'Online rescheduling closed on {date} at {time}. Contact your host to change this booking.':
    '在线改期已于{date} {time}截止。如需更改此预约，请联系主持人。',
  'Online cancellation closed on {date} at {time}. Contact your host to cancel this booking.':
    '在线取消已于{date} {time}截止。如需取消此预约，请联系主持人。',
  'The deadline for rescheduling this booking online has passed. Contact your host to change it.':
    '此预约的在线改期截止时间已过。如需更改，请联系主持人。',
  'The deadline for cancelling this booking online has passed. Contact your host to cancel it.':
    '此预约的在线取消截止时间已过。如需取消，请联系主持人。',
  'Skip to content': '跳至内容',
  '{0}: {1}': '{0}：{1}',
  '{0} {1}': '{0} {1}',
  '{0}{1}': '{0}{1}',
  'Show more': '展开',
  'Show less': '收起',
  'Current booking': '当前预约',
  'Current and common time zones': '当前和常用时区',
  'All time zones': '所有时区',
  'Please check the form': '请检查表单',
  'Could not save': '无法保存',
  Confirmed: '已确认',
  Ended: '已结束',
  'This meeting has ended.': '此会议已结束。',
  'Something went wrong': '出错了',
  Reload: '重新加载',
  'Scheduling page powered by Hourmere — pick a time that works.':
    '由 Hourmere 提供支持的预约页面，选择适合你的时间。',
  'Didn’t get the email? Check spam or junk and add the sender to your contacts.':
    '没收到邮件？请检查垃圾邮件文件夹，并将发件人加入通讯录。',
  'Accepting or declining the calendar invitation does not cancel the booking. To cancel, use “Cancel booking” here.':
    '在日历中接受或拒绝邀请不会取消预约。如需取消，请使用此处的“取消预约”。',
  'Accepting or declining the calendar invitation does not cancel the booking. To cancel, use the booking link in your Hourmere confirmation email.':
    '在日历中接受或拒绝邀请不会取消预约。如需取消，请使用 Hourmere 确认邮件中的预约链接。',
  'Privacy policy': '隐私政策',
  'Terms of service': '服务条款',
  // Google's official Simplified Chinese branding guidelines approve this wording.
  'Continue with Google': '继续使用 Google',
  'Sign in with Microsoft': '使用 Microsoft 登录',
  'Use a personal Microsoft account or a work or school account.':
    '使用个人 Microsoft 账号或工作或学校账号。',
  'Google sign-in shares your name, email and profile picture with Hourmere. Calendar access is a separate, optional step in Calendars.':
    '通过 Google 登录会向 Hourmere 提供你的姓名、邮箱和头像。日历访问是独立的可选步骤，可在“日历”页面连接。',
  'The original organizer’s verified invitation identity is unavailable. This booking will not switch organizers. Contact the host or cancel the booking.':
    '原组织者已验证的邀请身份不可用。此预约不会更换组织者。请联系主持人或取消预约。',

  'Automatic meeting links are unavailable. Contact the host or choose another meeting type.':
    '自动会议链接暂不可用，请联系主持人或选择其他活动类型。',
  'Meeting link': '会议链接',
  'Google calendar update': 'Google 日历更新',
  'Your booking is cancelled. The Google calendar update is pending.':
    '预约已取消，Google 日历仍在更新。',
  'Your time is reserved. The Google Meet link and final calendar invitation are being prepared.':
    '时段已为你保留，正在准备 Google Meet 链接和最终日历邀请。',
  'The Google calendar copy is cancelled. Cancelling does not revoke access to an existing Meet link.':
    'Google 日历中的副本已取消。取消预约不会撤销现有 Meet 链接的访问权限。',
  'Join Google Meet': '加入 Google Meet',
  'The meeting link could not be displayed. Check its status or contact the host.':
    '无法显示会议链接。请检查状态或联系主持人。',
  'Your booking is cancelled, but Google calendar cleanup needs the host’s attention.':
    '预约已取消，但主持人仍需处理 Google 日历中的清理。',
  'Your time is reserved, but the meeting link needs the host’s attention. The final calendar invitation has not been sent.':
    '时段已为你保留，但会议链接需要主持人处理，最终日历邀请尚未发送。',
  'Google may have created the meeting. Rechecking only looks for that meeting and never creates a replacement.':
    'Google 可能已创建会议。重新检查只会查找该会议，不会另外创建。',
  'Google is still preparing the Meet link after repeated checks. The host can recheck the existing request; a retry does not create a replacement meeting.':
    '多次检查后，Google 仍在准备 Meet 链接。主持人可重新检查现有请求；重试不会创建替代会议。',
  'The original Google calendar is unavailable. This booking will not switch to a different account or calendar.':
    '原 Google 日历不可用，此预约不会切换到其他账号或日历。',
  'The host needs to reconnect the original Google Calendar account before retrying.':
    '主持人需要重新连接原 Google 日历账号，然后再重试。',
  'Could not check the meeting link. Your booking has not been changed.':
    '无法检查会议链接，预约未被更改。',
  'Could not request a safe retry. Check the booking status before trying again.':
    '无法提交安全重试。请先检查预约状态，再决定是否重试。',
  'Requesting…': '正在请求…',
  'Retry Google calendar cleanup': '重试清理 Google 日历',
  'Recheck existing meeting': '重新查找现有会议',
  'Retry meeting link': '重试生成会议链接',
  'Check meeting link status': '检查会议链接状态',
  'Use the booking or failure email to check the meeting link.':
    '请通过预约邮件或失败通知中的链接检查会议状态。',
  'Time reserved; meeting link pending': '时段已保留，会议链接待生成',
  'Time reserved; meeting link needs attention': '时段已保留，会议链接需要处理',
  'Automatic Google Meet': '自动创建 Google Meet',
  'Create a unique Google Meet link for each booking': '为每次预约创建独立的 Google Meet 链接',
  'Automatic creation is unavailable on this instance or meeting mode. You can keep the provider label or use your own meeting link.':
    '此实例或会议模式不支持自动创建。你可以保留服务名称，或使用自己的会议链接。',
  'Google Meet (provider label only)': 'Google Meet（仅显示服务名称）',
  'Zoom (provider label only)': 'Zoom（仅显示服务名称）',
  'Automatic Google Meet supports individual meetings with one host only.':
    '自动 Google Meet 目前仅支持一位主持人的单人会议。',
  'An available team member will be assigned when you book.':
    '预约时将为你分配一位可用的团队成员。',
  'Host no longer available': '原主持人已不可用',

  Calendar: '日历',
  'Go to Hourmere': '前往 Hourmere',
  'Go to your event types': '前往你的活动类型',
  Key: '密钥',
  now: '当前',
  or: '或',
  'Sign in': '登录',
  Status: '状态',
  'There is nothing at this address.': '此地址没有内容。',
  Unknown: '未知',
  ' (primary)': '（主日历）',
  ' (personal)': '（个人）',
  'Interface language': '界面语言',
  'Language: {0}': '语言：{0}',
  '. If it was moved to another time, the new booking has its own link.':
    '。如果已改期，新预约有单独的链接。',
  '(optional, shared with your host)': '（可选，将与主持人共享）',
  '(optional, up to': '（可选，最多',
  '(optional)': '（可选）',
  ' (optional)': '（可选）',
  ' (optional, up to {count})': '（可选，最多{count}位）',
  ' (optional, shared with your host)': '（可选，将与主持人共享）',
  ': ': '：',
  '{name} ({detail})': '{name}（{detail}）',
  ' ({detail})': '（{detail}）',
  ' ({zone}, {offset})': '（{zone}，{offset}）',
  ' ({offset})': '（{offset}）',
  '{date}, {time}': '{date}，{time}',
  'Meeting length': '会议时长',
  'About this event': '关于此活动',
  'Add a guest': '添加来宾',
  'Add at most {0} guests.': '最多添加{0}位来宾。',
  'Add to your calendar': '添加到日历',
  'API keys': 'API 密钥',
  'Booked by': '预约人',
  Booking: '预约',
  'Booking confirmed': '预约已确认',
  'Booking…': '正在预约…',
  "Can't reach Hourmere. Check your connection and try again.":
    '无法连接 Hourmere。请检查网络连接后重试。',
  'Cancel booking': '取消预约',
  'Cancel this booking?': '取消此预约？',
  'Cancelled booking': '已取消的预约',
  'Cancelling…': '正在取消…',
  Change: '更改',
  'Change time': '更改时间',
  'Check the form and try again.': '请检查表单后重试。',
  'Check the highlighted fields.': '请检查标出的字段。',
  'Check this answer.': '请检查此回答。',
  'Check this box to continue.': '请勾选此项以继续。',
  'Choose a time zone from the list.': '请从列表中选择时区。',
  'Choose an option.': '请选择一个选项。',
  'Choose at least one option.': '请至少选择一个选项。',
  'Choose one of the options.': '请选择列表中的一个选项。',
  'Choose…': '请选择…',
  Close: '关闭',
  'Confirm booking': '确认预约',
  'Confirm new time': '确认新时间',
  Copied: '已复制',
  Copy: '复制',
  'Copy link': '复制链接',
  'Could not copy; select the text and copy it yourself': '无法复制；请选择文字并手动复制',
  'Download .ics file': '下载 .ics 文件',
  'Each guest needs a name on one line, at most 200 characters.':
    '每位来宾都需要单行姓名，最多 200 个字符。',
  'Each guest needs a valid email address.': '每位来宾都需要有效的邮箱地址。',
  Email: '邮箱',
  'Enter {0}.': '请输入{0}。',
  'Enter a name, at most 200 characters.': '请输入姓名，最多 200 个字符。',
  'Enter a phone number: digits, spaces and ( ) . - only, optionally starting with +.':
    '请输入电话号码：仅使用数字、空格和 ( ) . -，开头可加 +。',
  'Enter a valid email address, like name@example.com.':
    '请输入有效的邮箱地址，例如 name@example.com。',
  'Enter an email address.': '请输入邮箱地址。',
  'Enter your name on one line, at most 200 characters.': '请输入单行姓名，最多 200 个字符。',
  'Enter your name, at most 200 characters.': '请输入你的姓名，最多 200 个字符。',
  From: '从',
  'reschedule.previousTime': '从',
  'reschedule.newTime': '至',
  'Google Calendar': 'Google 日历',
  'Guest {0} email': '来宾{0}的邮箱',
  'Guest {0} name': '来宾{0}的姓名',
  Guests: '来宾',
  'guests.': '位来宾。',
  'has no events you can book right now.': '目前没有可预约的活动。',
  Host: '主持人',
  Hourmere: 'Hourmere',
  'In person': '线下见面',
  'is confirmed.': '已确认。',
  'It is shown only this once on this page, and anyone who has it can change your booking, so keep it private.':
    '此链接仅在此页面显示一次；持有链接的任何人都可更改你的预约，请妥善保管。',
  'It may be incomplete or mistyped. Open the link from your email again, or ask your host for help.':
    '链接可能不完整或有误。请重新打开邮件中的链接，或联系主持人。',
  'Keep booking': '保留预约',
  'Keep the current time': '保留当前时间',
  'Loading available times…': '正在加载可用时间…',
  'Loading your booking…': '正在加载你的预约…',
  'Loading…': '正在加载…',
  'MCP OAuth is disabled on this Hourmere instance.': '此 Hourmere 实例已禁用 MCP OAuth。',
  Me: '我',
  'Move your booking?': '更改预约时间？',
  'Moving the booking gave it a new link. Links in Hourmere’s emails keep working; the link shown when you first booked now shows the old, cancelled time.':
    '改期后会生成新链接。Hourmere 邮件中的链接仍然有效；最初预约时显示的链接现在指向旧的、已取消的时间。',
  'Moving…': '正在改期…',
  'Next month': '下个月',
  'No answer': '未回答',
  'No available times this month.': '本月没有可用时间。',
  'No time zone matches “': '没有匹配以下内容的时区：“',
  'no times available': '没有可用时间',
  'Online meeting': '线上会议',
  'Open your booking link': '打开预约链接',
  Outlook: 'Outlook',
  'Page not found': '找不到页面',
  'Phone call': '电话会议',
  'Pick a day to see its times.': '请选择日期以查看可用时间。',
  'The date you were viewing is no longer available. Please pick another day.':
    '之前查看的日期已不可用，请选择其他日期。',
  'Pick a new time': '选择新时间',
  'Pick a time': '选择时间',
  'Pick an event to see available times.': '选择活动以查看可用时间。',
  'Pick another time': '选择其他时间',
  'Powered by {0}': '由{0}提供支持',
  'Create your own booking link': '创建你自己的预约链接',
  'Previous month': '上个月',
  Question: '问题',
  Reason: '原因',
  'Remove control characters from the reason.': '请移除原因中的控制字符。',
  'Remove control characters from this answer.': '请移除此回答中的控制字符。',
  'Remove guest': '移除来宾',
  Reschedule: '改期',
  '{title}, {date}, {time}': '{title}，{date}，{time}',
  'Save your link to change or cancel': '保存用于更改或取消的链接',
  'Search by city or offset': '搜索城市（例如上海）或时差',
  'Search time zones': '搜索时区',
  'Show next month': '显示下个月',
  'Someone else just booked that time. Please pick another one.':
    '此时间刚被他人预约。请选择其他时间。',
  'Something went wrong on our side. Try again in a moment.': '服务端发生错误。请稍后重试。',
  'Something went wrong with this attempt. Please try again.': '此次尝试出现问题。请重试。',
  'That did not work. Try again.': '操作失败。请重试。',
  'That time is no longer available. Please pick another one.': '此时间已不可用。请选择其他时间。',
  'The host no longer allows guests. Remove the guests to continue.':
    '主持人已不再允许添加来宾。请移除来宾以继续。',
  'The link may be mistyped, or the host may have removed or renamed this event.':
    '链接可能有误，或主持人已移除或重命名此活动。',
  'The questions on this page have changed. Reload the page and try again.':
    '此页面的问题已更改。请刷新页面后重试。',
  'The available meeting lengths have changed. Please choose a length again.':
    '可选的会议时长已更改。请重新选择时长。',
  'There is nothing at this address. Check the link you were given.':
    '此地址没有内容。请检查收到的链接。',
  'This answer is required.': '此问题为必答项。',
  'This booking can no longer be moved to another time. You can still cancel it, or contact your host.':
    '此预约已无法改期。你仍可取消预约，或联系主持人。',
  'This booking is cancelled': '此预约已取消',
  'This booking is cancelled, so it can’t be changed.': '此预约已取消，无法更改。',
  'This booking just changed. Here it is as it is now; check it before trying again.':
    '此预约刚刚发生变更。请查看最新状态后再重试。',
  'This booking page doesn’t exist': '此预约页面不存在',
  'This booking was already cancelled.': '此预约已被取消。',
  'This booking was already made by an earlier attempt, so its link can’t be shown again.':
    '此前的尝试已创建此预约，因此无法再次显示预约链接。',
  'This booking was already made by an earlier attempt, so its link to change or cancel can’t be shown again. Use the link in your confirmation email instead.':
    '此前的尝试已创建此预约，因此无法再次显示更改或取消链接。请使用确认邮件中的链接。',
  'This connection attempt expired or was already used. Restart it from your AI app.':
    '此连接尝试已过期或已使用。请从 AI 应用重新开始。',
  'This connection request is invalid or expired. Restart it from your AI app.':
    '此连接请求无效或已过期。请从 AI 应用重新开始。',
  'This link doesn’t work': '此链接无法使用',
  'This meeting has already started, so it can’t be changed here.': '此会议已开始，无法在此更改。',
  'This meeting has already started, so it can’t be changed.': '此会议已开始，无法更改。',
  'Time zone': '时区',
  'Time zones': '时区',
  'time zones.': '个时区。',
  'Times on {0}': '{0}的时间',
  To: '至',
  'To be confirmed': '待确认',
  'To be confirmed by the host': '待主持人确认',
  'To see, reschedule or cancel a booking, open the link from your confirmation email or the one you saved when you booked. For your security it is removed from the address bar once opened, so reloading this page needs the link again.':
    '如需查看、改期或取消预约，请打开确认邮件中的链接，或预约时保存的链接。出于安全考虑，链接打开后会从地址栏移除，因此刷新页面后需重新打开链接。',
  'Too many requests from your network. Try again in {duration}.':
    '你的网络请求过多。请在{duration}后重试。',
  'Too many requests from your network. Wait a minute and try again.':
    '来自你所在网络的请求过多。请稍等一分钟后重试。',
  'Too many requests. Wait a minute and try again.': '请求过多。请稍等一分钟后重试。',
  'Try again': '重试',
  'Type to narrow down the': '输入文字以缩小范围，共',
  'Use at most {0} characters, without control characters.': '最多{0}个字符，且不能包含控制字符。',
  'Use at most {0} characters.': '最多{0}个字符。',
  'Use letters, digits and punctuation only, on one line.': '请仅使用单行字母、数字和标点符号。',
  'Use one line without control characters.': '请使用单行文字，且不含控制字符。',
  'Use this link to reschedule or cancel.': '使用此链接改期或取消。',
  'We could not confirm the change. This link now shows the booking as cancelled: if it was moved, the email about the new time has its link.':
    '无法确认此次更改。此链接现在显示预约已取消：如果已改期，新时间的通知邮件包含对应链接。',
  'We could not confirm whether your booking was moved. Open your link again to check before trying again.':
    '无法确认预约是否已改期。重试前，请重新打开预约链接以核对状态。',
  What: '事项',
  When: '时间',
  Where: '地点',
  with: '，与',
  You: '你',
  'You can add up to': '最多可添加',
  "You don't have permission to do that.": '你没有执行此操作的权限。',
  'You no longer have access to the selected organization.': '你已无权访问所选组织。',
  'You’re booked': '预约成功',
  Your: '你的',
  'Your booking': '你的预约',
  'Your booking could not be loaded': '无法加载你的预约',
  'Your booking is cancelled.': '你的预约已取消。',
  'Your booking is moved to the new time.': '你的预约已改至新时间。',
  'Your booking was not moved: the request did not go through. You can try again.':
    '你的预约未改期：请求未成功提交。你可以重试。',
  'Your details': '你的信息',
  'Your link to change or cancel this booking': '用于更改或取消此预约的链接',
  'Your name': '你的姓名',
  'Your session has ended. Sign in again.': '你的登录已过期。请重新登录。',
  'Your time zone ({0}) was not accepted. Change the time, pick another time zone and try again.':
    '时区（{0}）未被接受。请更改时间、选择其他时区后重试。',
  '1 time zone': '1 个时区',
  '{0} time zones': '{0}个时区',
  '(since {0})': '（自{0}起）',
  'Enter your name.': '请输入你的姓名。',
  'Enter a name.': '请输入姓名。',
  'Confirm your email address by signing in with an email link before using API keys':
    '使用 API 密钥前，请通过邮件链接登录以验证邮箱。',
  'Reconnect Google Calendar': '请重新连接 Google 日历。',
  'Make another schedule the default before deleting this one':
    '请先将其他日程设为默认，再删除此日程。',
  '{0} Your booking is not confirmed yet.': '{0}你的预约尚未确认。',
  'Reconnect before enabling busy times.': '启用忙闲同步前，请重新连接日历。',
  '{date}, loading': '{date}，正在加载',
  '{date}, available': '{date}，可预约',
  '{date}, no times available': '{date}，无可预约时间',
  '{count} time available on {day}.': '{day}有{count}个可预约时间。',
  '{count} times available on {day}.': '{day}有{count}个可预约时间。',
  '{count} day has available times this month.': '本月有{count}天可预约。',
  '{count} days have available times this month.': '本月有{count}天可预约。',
  'No time zone matches “{query}”.': '没有匹配“{query}”的时区。',
  'Your {event} with {host} is confirmed.': '你与{host}的“{event}”预约已确认。',
  'an AI agent (MCP)': 'AI 代理（MCP）',
  '{event} with {host}': '与{host}的{event}',
  'Required hosts:': '必选主持人：',
  'Required hosts: {hosts}': '必选主持人：{hosts}',
  "Host's time zone: {zone}": '主持人的时区：{zone}',
  "That's {time} for the host": '主持人当地时间为{time}',
  'Zoom meeting update': 'Zoom 会议更新',
  'Your booking is cancelled. The Zoom meeting update is pending.':
    '预约已取消，Zoom 会议仍在更新。',
  'Your time is reserved. The Zoom link and final calendar invitation are being prepared.':
    '时段已为你保留，正在准备 Zoom 链接和最终日历邀请。',
  'The original Zoom meeting has been cancelled.': '原 Zoom 会议已取消。',
  'Join Zoom meeting': '加入 Zoom 会议',
  'Your booking is cancelled, but Zoom cleanup needs the host’s attention.':
    '预约已取消，但主持人仍需处理 Zoom 中的清理。',
  'Zoom may have created the meeting. The host must inspect their Zoom account and remove any orphan before replacing or rebooking. This booking will never create another meeting.':
    'Zoom 可能已创建会议。主持人必须检查自己的 Zoom 账号，并在替换或重新预约前删除可能遗留的会议。此预约不会再创建其他会议。',
  'The host needs to reconnect the original Zoom meetings account before retrying.':
    '主持人需要重新连接原 Zoom 会议账号，然后再重试。',
  'Retry Zoom cleanup': '重试清理 Zoom',
  'Automatic Zoom meetings are disabled on this instance.': '此实例未启用自动 Zoom 会议。',
  'Automatic Zoom meetings are unavailable. Contact the host or choose another meeting type.':
    '自动 Zoom 会议暂不可用。请联系主持人或选择其他活动类型。',
  'Automatic Zoom supports individual meetings with exactly one host.':
    '自动 Zoom 仅支持恰好一位主持人的单人会议。',
  'The assigned host must configure Zoom in their own signed-in session.':
    '指定的主持人必须登录自己的账号配置 Zoom。',
  'Choose your own active Zoom account with meeting permissions. Reconnect it in Conference accounts if needed.':
    '请选择自己已启用且具有会议权限的 Zoom 账号。需要时请在会议账号页面重新连接。',
  'This team address is already in use. Choose another one.':
    '此团队地址已被使用。请选择其他地址。',
  'This team address is reserved. Choose another one.': '此团队地址为保留地址。请选择其他地址。',
  "You don't have permission to create a team.": '你没有创建团队的权限。',
  'You no longer have access to this team. Choose another team.':
    '你已无权访问此团队。请选择其他团队。',
  'Sign in with the email address that received this invitation. Signing in does not join the team.':
    '请使用收到此邀请的邮箱登录。登录不会自动加入团队。',
  'Keep your booking details and link before continuing to the host’s website.':
    '前往主办者的网站前，请保存预约详情和管理链接。',
  'Continue to {host}': '继续前往{host}',
  'Opens the host’s website in the parent page.': '将在上层页面中打开主办者的网站。',
  'Opens the host’s website in a new tab.': '将在新标签页中打开主办者的网站。',
  'Opens the host’s website in this tab.': '将在当前标签页中打开主办者的网站。',
  // Meeting poll reminder opt-out
  'meetingPoll.optOutError': '暂时无法关闭提醒，请重试。',
  // Public routing form
  'Loading form…': '正在加载表单…',
  'This form is unavailable': '此表单暂不可用',
  'Check the link you were given.': '请检查收到的链接。',
  'We couldn’t load this form. Try again.': '暂时无法加载此表单，请重试。',
  'This form has changed. Review your answers before continuing.':
    '此表单已更新。请检查你的答案，然后再继续。',
  'Select an option': '请选择一项',
  'Enter an answer.': '请填写答案。',
  'Enter a valid email address.': '请输入有效的邮箱地址。',
  'Enter {count} characters or fewer.': '答案不能超过{count}个字符。',
  'Remove unsupported characters from your answer.': '请从答案中删除不受支持的字符。',
  'Choose one of the available options.': '请从可用选项中选择一项。',
  'Review the highlighted answers.': '请检查标有错误提示的答案。',
  'We couldn’t submit your answers. Try again.': '暂时无法提交答案，请重试。',
  'Submitting…': '正在提交…',
  Continue: '继续',
  'Thank you': '谢谢',
  Optional: '选填',
  // MCP OAuth SSO delegation
  'Complete team SSO before trying again. If you already approved the connection, bind its SSO delegation to continue.':
    '请先完成团队 SSO 验证，再重试。如果你已批准此连接，请绑定其 SSO 委托后继续。',
  // Routing continuation booking
  'Open the original form to request a new booking link.': '请打开原表单，获取新的预约链接。',
  // Invitee routing form answers
  'Your routing form answers': '你的分流表单答案',
  // Team member single sign-on
  'Sign in with single sign-on': '使用单点登录',
  'Opening single sign-on…': '正在打开单点登录…',
  'Single sign-on is unavailable. Try again or use another sign-in method.':
    '暂时无法使用单点登录。请重试，或改用其他登录方式。',
  'Verify your email': '验证你的邮箱',
  'To continue, sign in with your usual method or use a current team invitation.':
    '若要继续，请使用平时的方式登录，或通过仍有效的团队邀请加入。',
  'Return to the tab where you requested verification to continue.':
    '请返回发起验证的标签页继续操作。',
  'Copy the link from your email and paste it into the tab where you requested verification.':
    '请从邮件中复制验证链接，并粘贴到发起验证的标签页。',
  // Microsoft Teams meeting locations
  'Microsoft Teams': 'Microsoft Teams',
  'Join Microsoft Teams': '加入 Microsoft Teams 会议',
  'The Teams link isn’t ready yet.': 'Teams 会议链接尚未就绪。',
  'The booking is still scheduled without a Teams link.': '预约仍然有效，但没有 Teams 会议链接。',
  // Booking page preview
  'These are sample times. Booking is disabled in the preview.':
    '这些时间仅供示例。预览中无法提交预约。',
  // Rescheduled booking links
  'This booking was moved to a new time. The new booking has its own link.':
    '此预约已改期。新预约有自己的链接。',
  // Booking location changes
  'The meeting location has changed. Please choose a time again.':
    '会议地点已变更。请重新选择时间。',

  // Microsoft Teams host authorization
  'The assigned host must configure Microsoft Teams in their own signed-in session.':
    '指定的主持人须登录自己的账户来配置 Microsoft Teams。',

  // Paid booking details
  'bookingPayment.label': '付款',
  'bookingPayment.paid': '已支付{amount}',
  'bookingPayment.refund': '退款',
  'bookingPayment.requested': '已申请退款',
  'bookingPayment.pending': '退款处理中',
  'bookingPayment.succeeded': '退款已发出',
  'bookingPayment.failed': '退款失败',
  'bookingPayment.none': '无退款',
  'bookingPayment.unknown': '无法获取状态',
  // Paid booking checkout
  'Price: {amount}': '价格：{amount}',
  'Starting Checkout…': '正在打开支付页面…',
  'Continue to payment': '继续付款',
  'Payment status': '付款状态',
  'Waiting for payment confirmation': '正在等待付款确认',
  'Reservation expired': '时间保留已到期',
  'Reservation cancelled': '时间保留已取消',
  'A full refund has been requested.': '已申请全额退款。',
  'Stripe is processing the refund.': 'Stripe 正在处理退款。',
  'Stripe has sent your refund. Your bank may take time to post it.':
    'Stripe 已发出退款，银行入账可能需要一些时间。',
  'The refund could not be completed. Contact the host for help.': '退款未能完成，请联系主持人。',
  'We couldn’t find this payment attempt': '找不到此次付款',
  'Return to the tab where you started payment. If your booking was confirmed, use the link in your confirmation email.':
    '请返回发起付款的标签页。如果预约已确认，请使用确认邮件中的链接。',
  'We couldn’t check the payment. Try again before starting another booking.':
    '暂时无法查询付款状态。请先重试查询，再发起新的预约。',
  'Your time is reserved for up to 30 minutes. Hourmere will confirm the booking after it receives the payment.':
    '该时段最多保留 30 分钟。Hourmere 收到付款后会确认预约。',
  'Release unpaid reservation': '取消保留的时段',
  'Payment arrived after the reservation ended. Your booking was not confirmed.':
    '付款在时间保留结束后到账，预约未确认。',
  'Manage booking': '管理预约',
  'Choose another time': '选择其他时间',
  'The price has changed. Review the updated price and choose a time again.':
    '价格已变动。请查看新价格并重新选择时间。',
  'Online payment is temporarily unavailable. Please contact the host.':
    '暂时无法在线付款，请联系主持人。',
  'We couldn’t open Stripe Checkout. Try again to continue this payment attempt.':
    '无法打开 Stripe 支付页面，请重试以继续此次付款。',
  'Open booking page to pay': '打开预约页面付款',
  'The suggested time is selected. Review the details before continuing to payment.':
    '已选中建议的时间。请核对详情后继续付款。',
  'You’ll pay securely on Stripe. Your booking is confirmed only after Hourmere receives the payment. If you cancel the booking, a full refund is requested.':
    '你将在 Stripe 安全付款。Hourmere 收到付款后才会确认预约。如果取消预约，系统会申请全额退款。',

  // Team public home
  'This team has no public events right now.': '此团队目前没有公开活动。',
  'This team page is unavailable.': '此团队页面暂不可用。',
  'Couldn’t load this team page.': '无法加载此团队页面。',

  // Departure booking handoff
  'departureHandoff.title': '查看预约交接提议',
  'departureHandoff.allMustAccept':
    '预约人和每位来宾都必须接受这份提议。只要有一人拒绝或未回复，交接就无法进行。',
  'departureHandoff.privateLink':
    '请妥善保管此链接。任何获得链接的人都能代你回复。仅最新链接有效。',
  'departureHandoff.deadline': '请在此时间之前回复',
  'departureHandoff.current': '当前预约',
  'departureHandoff.proposed': '拟议预约',
  'departureHandoff.duration': '时长',
  'departureHandoff.answers': '将与新主持人共享的回答',
  'departureHandoff.decision': '你的决定',
  'departureHandoff.accept': '接受',
  'departureHandoff.decline': '拒绝',
  'departureHandoff.submit': '提交决定',
  'departureHandoff.submitting': '正在提交决定…',
  'departureHandoff.accepted': '已记录接受',
  'departureHandoff.declined': '已记录拒绝',
  'departureHandoff.refused': '你已拒绝这份提议，提议随之关闭。当前预约保持原样。',
  'departureHandoff.unavailable': '此交接链接不可用',
  'departureHandoff.recovery': '请使用收到的最新链接，或联系团队寻求帮助。',
  'departureHandoff.readAgain': '重新查看提议',
  'departureHandoff.loadError': '无法加载提议，请重新查看。',
  'departureHandoff.uncertain': '无法确认你的决定是否已记录。再次尝试前，请先重新查看提议。',
  'departureHandoff.rateLimited': '尝试次数过多，请稍候再查看提议。',
  'departureHandoff.currentUntilComplete': '团队完成交接之前，当前预约仍保持确认。',
  // Booking activity charts
  'Booking actions over time': '预约操作趋势',
  'The charts share a count scale. See the daily table below for exact counts.':
    '各图表使用相同的数量刻度。具体数量请见下方每日统计表。',
  'No booking actions were recorded in this range.': '此日期范围内没有新建、改期或取消预约的记录。',

  // Booking activity chart navigation
  'Use the arrow keys to move by day, Home or End to jump, and Escape to leave the chart.':
    '按方向键逐日查看，按 Home 或 End 跳至首日或末日，按 Esc 离开图表。',
  'Total {total}. Peak: {date}, {count}.': '总计{total}次。{date}的操作次数最多，为{count}次。',
  'Total {total}. No activity in this chart.': '总计{total}次。此图表无活动记录。',
  '{date}. {action}: {count}.': '{date}，{action}{count}次。',
  'View daily booking activity table': '查看每日预约统计表',

  // Visitor time display
  'visitorTimeDisplay.title': '时间显示',
  'visitorTimeDisplay.clock': '时间格式',
  'visitorTimeDisplay.weekStart': '每周第一天',
  'visitorTimeDisplay.auto': '浏览器默认',
  'visitorTimeDisplay.12h': '12 小时制',
  'visitorTimeDisplay.24h': '24 小时制',
  'visitorTimeDisplay.monday': '星期一',
  'visitorTimeDisplay.sunday': '星期日',
  'visitorTimeDisplay.saturday': '星期六',

  // Admin mobile navigation
  'Navigation menu': '导航菜单',
} as const
