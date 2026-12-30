import { createHmac } from 'node:crypto'

export function mailRecipientHash(
  email: string,
  secret: string,
  purpose:
    | 'booking'
    | 'sign-in'
    | 'invitation'
    | 'mailbox-proof'
    | 'workflow'
    | 'mail-feedback'
    | 'calendar-reply-notice'
    | 'booking-domain-notice',
): Buffer {
  // Keep each purpose separate and derive the key independently from other uses of the auth secret.
  const key = createHmac('sha256', secret)
    .update('hourmere/notification-recipient-hash/v1', 'utf8')
    .digest()
  return createHmac('sha256', key)
    .update(`${purpose}\0`, 'utf8')
    .update(email.trim().toLowerCase(), 'utf8')
    .digest()
}
