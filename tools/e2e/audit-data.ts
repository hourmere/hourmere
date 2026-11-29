// Deliberately synthetic, public fixture text. No production accounts or credentials.
export const AUDIT_NOW = '2030-01-07T10:00:00.000Z'
export const AUDIT_BOOKING_START = '2030-01-09T14:00:00.000Z'
export const AUDIT_BOOKING_END = '2030-01-09T14:30:00.000Z'
export const AUDIT_HOST_TIME_ZONE = 'America/New_York'
// 11:30 PM–12:15 AM locally: the next-day end includes its date in the host list.
export const AUDIT_OVERNIGHT_BOOKING_START = '2030-11-26T04:30:00.000Z'
export const AUDIT_OVERNIGHT_BOOKING_END = '2030-11-26T05:15:00.000Z'
export const AUDIT_TITLE = '跨地区产品设计与项目协作讨论：这是一段用于检查窄屏换行的中文活动标题'
export const AUDIT_DESCRIPTION =
  'Synthetic layout fixture. Discuss scheduling, accessibility, and responsive interfaces. ' +
  '这是一段用于测量中文长文本换行的合成活动说明。详情请见：' +
  `https://hourmere.invalid/${'unbrokenlayoutmeasurement'.repeat(16)}`
export const AUDIT_EMAIL = `${'long.synthetic.attendee.'.repeat(6)}@hourmere.invalid`
export const AUDIT_CONFIRMATION_EMAIL = `${'synthetic.confirmation.'.repeat(6)}attendee@hourmere.invalid`
export const AUDIT_TEAM_NAME = 'InternationalResearchAndSchedulingTeam'.repeat(5)
export const AUDIT_GUEST_NAME = '跨地区协作访客InternationalResearchGuest'.repeat(5)
export const AUDIT_HOST_NOTE =
  'Thanks for joining this synthetic scheduling discussion.\n' +
  '请分享你的后续问题：这是一段用于检查窄屏留言输入框的合成主持人留言。'

const standardAuditText = {
  title: AUDIT_TITLE,
  description: AUDIT_DESCRIPTION,
  hostName: 'Fixture Host',
  hostEmail: 'synthetic-host@hourmere.invalid',
  teamName: AUDIT_TEAM_NAME,
  attendeeName: 'Synthetic long-email invitee',
  attendeeEmail: AUDIT_EMAIL,
  teamAttendeeName: 'Synthetic team invitee',
  guestName: AUDIT_GUEST_NAME,
  confirmationName: 'Synthetic audit invitee',
  confirmationEmail: AUDIT_CONFIRMATION_EMAIL,
}

type AuditText = typeof standardAuditText & { meetingUrl?: string }

// Keep the real booking form within its input limits, with a valid address shape and a
// reserved domain. The combining acute accent is deliberately decomposed.
const longEmailDomain = `${'scheduling'.repeat(5)}.${'accessibility'.repeat(4)}.example.invalid`
const longMeetingUrl = `https://hourmere.invalid/${'unbrokensyntheticmeetingreference'.repeat(45)}`
const longAuditText: AuditText = {
  title: `跨地区产品设计与无障碍测试 🧑🏽‍💻 Cafe\u0301 ${'InternationalDesignReview'.repeat(6)}`,
  description: `跨地区日程讨论 📅 Cafe\u0301\n${longMeetingUrl}`,
  hostName: `林晓明 🧑🏽‍💻 Rene\u0301e ${'InternationalSchedulingResearcher'.repeat(5)}`,
  hostEmail: `synthetic-host.${'long'.repeat(11)}@${longEmailDomain}`,
  teamName: `全球产品设计与日程协作团队 🌏 ${'InternationalResearchAndSchedulingTeam'.repeat(4)}`,
  attendeeName: `预约参加者 👩🏽‍🔬 Joa\u0301o ${'InternationalAccessibilityResearcher'.repeat(4)}`,
  attendeeEmail: `synthetic-attendee.${'long'.repeat(11)}@${longEmailDomain}`,
  teamAttendeeName: `团队预约参加者 📅 Andre\u0301 ${'InternationalTeamSchedulingParticipant'.repeat(4)}`,
  guestName: `跨地区协作访客 👩🏽‍🚀 Zoe\u0301 ${'InternationalResearchGuest'.repeat(6)}`,
  confirmationName: `确认预约参加者 🧑🏽‍💻 Elie\u0301 ${'InternationalBookingConfirmation'.repeat(5)}`,
  confirmationEmail: `synthetic-confirmation.${'long'.repeat(10)}@${longEmailDomain}`,
  meetingUrl: longMeetingUrl,
}

export function auditText(longText: boolean): AuditText {
  return longText ? longAuditText : standardAuditText
}

export interface AuditFixtureState {
  longText: boolean
  text: AuditText
  userId: string
  organizationId: string
  teamOrganizationId: string
  eventTypeId: string
  scheduleId: string
  bookingId: string
  teamBookingId: string
  manageToken: string
  bookingPath: string
  teamBookingPath: string
}

// Mask all capability presentations, including inputs whose current value is a DOM
// property rather than an HTML attribute. Text matching also covers plain-text emails.
export const visualMaskSelector = [
  'input[readonly]',
  'textarea[readonly]',
  'input[type="email"]',
  'input[name*="token" i]',
  'input[id*="token" i]',
  'input[value*="hm_"]',
  'a[href*="token=" i]',
  'a[href^="mailto:"]',
  '[data-private]',
  '.manage-link',
  'code',
  'pre',
].join(',')
export const visualMaskText =
  /[^\s@]+@[^\s@]+|\bhm_[a-z\d_]+|[#?]token=|(?:https?:\/\/)?127\.0\.0\.1:\d+/i
