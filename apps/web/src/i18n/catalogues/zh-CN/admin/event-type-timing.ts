export const eventTypeTiming = {
  'Current value: {value} {unit}.': '当前值：{value} {unit}。',
  minutes: '分钟',
  hours: '小时',
  days: '天',
  'How far into the future invitees can book, in calendar days.':
    '受邀人可以提前多少个日历日预约。',
  'All 12 lengths are in use. Remove a length in Additional durations before adding another.':
    '已使用全部 12 个时长。请先在「更多时长」中移除一个时长，再添加新时长。',
  'All 12 lengths are in use. Remove a length before adding another.':
    '已使用全部 12 个时长。请先移除一个时长，再添加新时长。',
  'Default duration presets': '默认时长快捷选项',
  'Custom duration': '自定义时长',
  '{minutes} minutes': '{minutes}分钟',
  Minutes: '分钟',
  'Time unit: hours': '小时',
  Days: '天',
  '{label} unit': '{label}单位',
  'Enter {min}–{max} {unit}, in whole {storageUnit}.':
    '请输入{min}–{max} {unit}，且必须为整数{storageUnit}。',
  'Empty: no limit.': '留空表示不限制。',
  'Additional durations': '更多时长',
  'Duration (minutes)': '时长（分钟）',
  'Allowed durations': '可选时长',
  'Offer 1–12 different lengths, from 1 to 1,440 minutes. Invitees choose a length before a time.':
    '提供 1–12 种不同时长，每种为 1–1440 分钟。受邀人先选择时长，再选择时间。',
  'Offered lengths': '已提供的时长',
  'Keep at least one length. Removing the default selects the first remaining length.':
    '请保留至少一种时长。移除默认时长后，将使用剩余的第一种时长作为默认值。',
  'Quick durations': '常用时长',
  'Add {0}': '添加{0}',
  'Duration to add (minutes)': '要添加的时长（分钟）',
  'Add duration': '添加时长',
  'Default duration': '默认时长',
  'Selected when an invitee opens the booking page. They can choose another offered length.':
    '受邀人打开预约页面时，将预选此时长。他们可以选择你提供的其他时长。',
  'This duration is already in the list.': '此时长已在列表中。',
  'Offer from 1 to 12 durations.': '请提供 1–12 种时长。',
  'Offer each duration only once.': '每种时长只能提供一次。',
  'Include the default duration in the allowed durations.': '请在可选时长中包含默认时长。',
  'Added {0}.': '已添加{0}。',
  '.': '。',
  '{0}–{1}.': '{0}–{1}。',
  '= {0}.': '= {0}。',
  'Booking window': '可预约范围',
  'Bookings per day, {0}–{1}. Empty: no limit.': '每天的预约数量，{0}–{1}。留空表示不限。',
  'Buffer after': '会后缓冲',
  'Buffer before': '会前缓冲',
  'Bookings per week, {0}–{1}. Empty: no limit.': '每周的预约数量，{0}–{1}。留空表示不限。',
  'Bookings per month, {0}–{1}. Empty: no limit.': '每月的预约数量，{0}–{1}。留空表示不限。',
  'Booking limits changed elsewhere. Reload to see the current limits before saving again. Your changes have not been saved.':
    '预约上限已在其他地方更改。请重新加载查看当前上限后再保存。你的更改尚未保存。',
  Duration: '时长',
  'Free time kept after each meeting.': '每次会议后保留的空闲时间。',
  'Free time kept before each meeting.': '每次会议前保留的空闲时间。',
  'Minimum notice': '最短提前预约时间',
  'the duration': '活动时长',
  'every {0} (the duration)': '每{0}（会议时长）',
  'Rescheduling also closes when the cancellation deadline passes.':
    '取消截止时间一到，受邀人也将无法改期。',
  'Invitee reschedule deadline': '受邀人改期截止时间',
  'Invitee cancellation deadline': '受邀人取消截止时间',
  'until the meeting starts': '会议开始前均可操作',
  'How long before the start invitees can no longer reschedule with their booking link. Each booking keeps the deadline it was booked with, and you can still change it yourself.':
    '会议开始前多久起，受邀人无法再通过预约链接改期。每个预约沿用预约时的截止时间；你自己仍可更改预约。',
  'How long before the start invitees can no longer cancel with their booking link. Each booking keeps the deadline it was booked with, and you can still cancel it yourself.':
    '会议开始前多久起，受邀人无法再通过预约链接取消。每个预约沿用预约时的截止时间；你自己仍可取消预约。',
  // Additional durations
  'Removed {0}. Selected length: {1}.': '已移除{0}。当前选中的时长为{1}。',
} as const
