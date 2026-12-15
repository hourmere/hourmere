export const bookingHandoff = {
  'Book again with another host': '重新预约其他主持人',
  'A host has left the team, so this booking cannot be rescheduled. Hourmere does not automatically assign another host.':
    '一位主持人已离开团队，因此此预约无法改期。Hourmere 不会自动指派其他主持人。',
  'An admin cancels this booking here before it starts.': '管理员在预约开始前，在此页面取消预约。',
  'This booking is already cancelled. Continue with the next step.': '此预约已取消，请继续下一步。',
  'This booking has already started. Wait until it ends or coordinate with the hosts offline.':
    '此预约已开始，请等待结束或与主持人线下协调。',
  'Then ask the guest to book again from the event’s public booking page.':
    '然后请访客从活动的公开预约页面重新预约。',
  'Open public booking page': '打开公开预约页面',
  'The event is no longer bookable.': '此活动已无法预约。',
  'Ask an admin to repair and reactivate the event, or create a new event, before the guest books again.':
    '请管理员修复并重新启用此活动，或创建新活动，再请访客重新预约。',
  'Cancellation notifications are queued. Email delivery is not confirmed.':
    '取消通知已加入发送队列，邮件是否送达尚未确认。',
  'Your time zone: {zone}': '你的时区：{zone}',
  'Cancellation notifications': '取消通知',
  'Cancellation emails go to the invitee and guests below, and saved hosts who are still verified members of this team. Departed hosts are not notified.':
    '取消邮件将发给下列预约访客和来宾，以及仍是本团队成员且邮箱已验证的原主持人。已离队的主持人不会收到通知。',
  'Email delivery is not guaranteed. Contact the invitee directly if needed.':
    '无法保证邮件送达，请按需直接联系预约访客。',
  'Hourmere does not automatically assign another host. A replacement requires a new booking.':
    'Hourmere 不会自动指派其他主持人。如需替代安排，必须重新预约。',
  // Booking handoff
  'Booking handoff': '预约交接',
  'Handoff status': '交接状态',
  'Preview handoff': '试算交接',
  'Refresh handoff': '刷新交接状态',
  'Confirm handoff': '确认交接',
  'Checking handoff…': '正在检查交接…',
  'Confirming handoff…': '正在确认交接…',
  'Replacement host': '接任主持人',
  'Proposed time': '拟议时段',
  'Previewed at': '试算时间',
  'Consent deadline: {time}': '同意截止时间：{time}',
  'Pending approvals: {count}': '待确认人数：{count}',
  'Preview the replacement host and time. A preview does not reserve the slot.':
    '试算接任主持人与时段。试算不会占用时段。',
  'No handoff offer is available yet.': '尚无交接提议。',
  'All participants have approved.': '所有参加者均已同意。',
  'Consent has expired. The offer leaves the booking unchanged. A new offer needs new approvals.':
    '同意期限已过。此提议不会更改预约。新提议需要重新获得同意。',
  'That time is unavailable for the replacement host. Refresh the preview or use manual rebooking.':
    '接任主持人无法接受该时段。请重新试算或手动重新预约。',
  'The proposed time is available.': '拟议时段可预约。',
  'Calendar availability could not be verified. Ask the replacement host to check calendar sync, then refresh the preview.':
    '暂时无法核实日历可用性。请让接任主持人检查日历同步，然后重新试算。',
  'The meeting location is unavailable. Ask the replacement host to check their meeting setup, then refresh the preview.':
    '会议地点不可用。请让接任主持人检查会议设置，然后重新试算。',
  'This handoff changed. Refresh the preview before confirming.':
    '此交接已变更。请重新试算后再确认。',
  'This booking is no longer eligible for handoff. Refresh the booking or coordinate a replacement manually.':
    '此预约已不符合交接条件。请刷新预约或手动协调替换。',
  'The replacement host is no longer eligible. Check the event type’s host setup, then refresh the preview.':
    '接任主持人已不符合条件。请检查活动类型的主持人设置，然后重新试算。',
  'Booking handoff is unavailable.': '预约交接暂不可用。',
  'Could not check the handoff. Refresh to try again.': '无法检查交接。请刷新后重试。',
  'Could not confirm whether the handoff completed. Refresh its status before trying again.':
    '无法确认交接是否完成。请先刷新交接状态。',
  'Confirming checks the time again, cancels the original booking and creates a separate replacement.':
    '确认时会重新检查时段，然后取消原预约并创建独立的新预约。',
  'Booking handoff completed.': '预约交接已完成。',
  'The original booking was cancelled and a replacement was created. Cancellation and confirmation notices were queued.':
    '原预约已取消，新预约已创建。取消和确认通知已进入发送队列。',
  'View replacement booking': '查看新预约',
  'The replacement meeting link is being prepared. Refresh the handoff to check its status.':
    '正在生成新会议链接。请刷新交接查看状态。',
  'The replacement meeting link is ready.': '新会议链接已就绪。',
  'The replacement meeting link could not be verified. The replacement booking is confirmed. Ask its host to check their meeting account, then refresh the handoff.':
    '无法核实新会议链接是否就绪。新预约已确认。请让接任主持人检查会议账户，然后刷新交接。',
  'The replacement meeting status is unavailable. Refresh the handoff to check again.':
    '暂时无法获取新会议状态。请刷新交接后重试。',
  'Cleanup of the original meeting is pending.': '原会议等待清理。',
  'Cleanup of the original meeting could not be verified. Ask the original meeting account owner to check for a remaining meeting.':
    '无法核实原会议是否已清理。请让原会议账户的所有者检查是否还有残留会议。',
  'Google Meet': 'Google Meet',
  Zoom: 'Zoom',
  // Departure handoff calendar cleanup
  'Cleanup in the original calendar or meeting account is pending.':
    '原日历或会议账户仍有待处理的清理工作。',
  'Cleanup in the original calendar or meeting account could not be verified. Ask the account owner to check for remaining entries.':
    '无法确认原日历或会议账户中的条目是否已清理。请账户所有者检查是否仍有条目。',
  // Booking handoff mail status
  'Attendee cancellation email': '参与者取消邮件',
  'Attendee confirmation email': '参与者确认邮件',
  'Mail server acceptance unconfirmed': '邮件服务器尚未确认接收',
  'Email delivery incomplete': '邮件投递未完成',
  'Email delivery unavailable': '邮件投递不可用',
  // Departure booking handoff
  'Participant consent is pending. The booker and every guest must approve. A single missing reply blocks the handoff. The original booking stays confirmed.':
    '正在等待参加者同意。预约人和每位来宾都必须同意。只要有一人未回复，交接就无法进行。原预约仍保持确认。',
  'This handoff offer is closed. A new offer needs fresh approvals from everyone. You can also coordinate a replacement manually.':
    '此交接提议已关闭。发起新提议需要所有参与者重新同意，也可以人工协调新的预约。',
  'Cleanup of the tracked entries in the original calendar or meeting account is complete.':
    '已清理原日历或会议账号中有记录的条目。',
  // Departure handoff proposal management
  'Departing host': '离队主持人',
  'Create proposal': '创建提议',
  'New version': '新版本',
  'Handoff proposal': '交接提议',
  'Version {version}': '版本{version}',
  'Expires at': '截止时间',
  Decision: '决定',
  Delivery: '投递状态',
  'Awaiting decision': '等待回复',
  Approved: '已同意',
  Declined: '已拒绝',
  Queued: '等待发送',
  'Delivery unconfirmed': '投递结果未确认',
  'Delivery failed': '投递失败',
  'Not sent': '未发送',
  Closed: '已关闭',
  Superseded: '已被新版本替代',
  Withdrawn: '已撤回',
  Withdraw: '撤回',
  Resend: '重发',
  'Resend proposal link?': '重发提议链接？',
  'Withdraw proposal?': '撤回提议？',
  'Sending a new link replaces the recipient’s previous link.':
    '发送新链接后，该收件人的旧链接将失效。',
  'Withdrawing revokes all links for this version. The original booking stays confirmed.':
    '撤回会使此版本的所有链接失效，原预约仍保持确认。',
  'Leave blank to keep the original booking time.': '留空以保留原预约的开始时间。',
  'Enter a valid start time in the displayed time zone.': '请输入所示时区中的有效开始时间。',
  'Creating proposal…': '正在创建提议…',
  'Withdrawing proposal…': '正在撤回提议…',
  'Could not verify the proposal change. Refresh handoff before trying again.':
    '无法确认提议是否已更新。请刷新交接状态后重试。',
  'The send limit for this booking has been reached.': '此预约已达到发送上限。',
  'A link is already queued for this recipient.': '已有发给此收件人的链接在等待发送。',
  'The proposal link could not be queued. Try again later.':
    '无法将提议链接加入发送队列。请稍后重试。',
  'No recipient status is available for this version.': '此版本没有可查看的收件人状态。',
  'Resend unavailable': '暂不可重发',
  'Proposal link queued.': '提议链接已加入发送队列。',
  // Automatic departure handoff
  'Manage automatic handoff': '管理自动交接',
  'Automatic handoff': '自动交接',
  'Start automatic handoff for this departed member': '为这位已离队成员启动自动交接',
  'This run processes up to ten fully approved proposals. Pause or stop before the next booking is processed.':
    '本轮最多处理十笔已获全员同意的提议。暂停或停止会在处理下一笔预约前生效。',
  'Refresh run receipt': '刷新运行回执',
  'Run receipt': '运行回执',
  Pause: '暂停',
  Resume: '恢复',
  Stop: '停止',
  Running: '运行中',
  Stopped: '已停止',
  Applied: '已交接',
  'No longer eligible': '已不符合条件',
  'Processing failed': '处理失败',
  'Proposal version {version}': '提议版本{version}',
  'View original booking': '查看原预约',
  'Checking the run receipt…': '正在查看运行回执…',
  'Updating automatic handoff…': '正在更新自动交接…',
  'The departed member has rejoined this team.': '这位已离队成员已重新加入团队。',
  'The session that started or resumed this run lost access.':
    '启动或恢复本轮交接的会话已失去访问权限。',
  'The run expired.': '本轮交接已过期。',
  'No fully approved proposals are eligible for automatic handoff.':
    '没有已获全员同意且符合自动交接条件的提议。',
  'A handoff run is already running or paused for this team.':
    '此团队已有一轮交接正在运行或处于暂停状态。',
  'Wait at least one minute between starting handoff runs.': '两轮交接的启动时间至少间隔一分钟。',
  'This run is no longer available.': '此轮交接已不可用。',
  'The run changed. Refresh the run receipt.': '本轮交接状态已变化。请刷新运行回执。',
  'Could not confirm that automatic handoff started. Try starting again.':
    '无法确认自动交接是否已启动。请重试。',
  'Could not update automatic handoff. Refresh the run receipt before trying again.':
    '无法更新自动交接。请刷新运行回执后重试。',
  'Could not load the run receipt. Try refreshing it.': '无法加载运行回执。请尝试刷新。',
  'The automatic handoff queue is temporarily unavailable.': '自动交接队列暂时不可用。',
  // Departure handoff confirmations and host labels
  'Original host': '原主持人',
  'Departed host': '已离队的主持人',
  'Start automatic handoff?': '启动自动交接？',
  'Stop automatic handoff?': '停止自动交接？',
  'Start automatic handoff': '启动自动交接',
  'This run processes up to {count} fully approved bookings, with at least {seconds} seconds between bookings. You can pause or stop it.':
    '本轮最多处理{count}笔已获全员同意的预约，每笔之间至少间隔{seconds}秒。你可以暂停或停止本轮交接。',
  'Remaining bookings will not be processed. Their original bookings stay unchanged.':
    '尚未处理的预约将停止交接，相应的原预约保持不变。',
} as const
