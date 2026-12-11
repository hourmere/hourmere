import type { InterfaceLanguage } from '@hourmere/core/language'
import { mailMessage } from './catalogue.ts'
import type { MailMessage } from './index.ts'
import { singleLine } from './text.ts'

export function calendarReplyEmail({
  to,
  language,
  attendee,
  booking,
  partstat,
  messageId,
}: {
  to: string
  language: InterfaceLanguage
  attendee: string
  booking: string
  partstat: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE'
  messageId: string
}): MailMessage {
  return {
    sensitive: true,
    to,
    messageId,
    subject: mailMessage(language, 'calendarReply.subject'),
    text: mailMessage(language, `calendarReply.${partstat}`, {
      attendee: singleLine(attendee),
      booking: singleLine(booking),
    }),
  }
}
