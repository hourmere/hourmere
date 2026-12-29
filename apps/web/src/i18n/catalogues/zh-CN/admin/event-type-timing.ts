export const eventTypeTiming = {
  minutes: '分钟',
  hours: '小时',
  days: '天',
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
  '= {0}.': '= {0}。',
  'Booking window': '可预约范围',
  'Buffer after': '会后缓冲',
  'Buffer before': '会前缓冲',
  'Booking limits changed elsewhere. Reload to see the current limits before saving again. Your changes have not been saved.':
    '预约上限已在其他地方更改。请重新加载查看当前上限后再保存。你的更改尚未保存。',
  Duration: '时长',
  'Minimum notice': '最短提前预约时间',
  'Rescheduling also closes when the cancellation deadline passes.':
    '取消截止时间一到，受邀人也将无法改期。',
  'Invitee reschedule deadline': '受邀人改期截止时间',
  'Invitee cancellation deadline': '受邀人取消截止时间',
  // Additional durations
  'Removed {0}. Selected length: {1}.': '已移除{0}。当前选中的时长为{1}。',
  // Shorter help text
  'Leave empty to space start times by the meeting length.': '留空则按会议时长排列开始时间。',
  'How long before a meeting people must book.': '最晚要提前多久预约。',
  'How many days ahead people can book.': '最早可以提前多少天预约。',
  'Leave empty for no limit.': '留空不限。',
  'Free time before each meeting.': '会议前留出的空档。',
  'Free time after each meeting.': '会议后留出的空档。',
  'Invitees can’t reschedule in this period before the meeting starts. You still can. Leave empty for no limit.':
    '会议开始前这段时间内，受邀人不能自己改期（你仍然可以）。留空不限。',
  'Invitees can’t cancel in this period before the meeting starts. You still can. Leave empty for no limit.':
    '会议开始前这段时间内，受邀人不能自己取消（你仍然可以）。留空不限。',
} as const
