import { hkdfSync } from 'node:crypto'
import { decryptCredential } from '@hourmere/calendars'
import { z } from 'zod'

export function calendarReplySpoolEncryptionKey(secret: string): Buffer {
  // Rotation of an adapter's signing secret must leave the spool readable.
  return Buffer.from(
    hkdfSync('sha256', secret, 'Hourmere calendar replies', 'inbound-spool-v1', 32),
  )
}

export function calendarReplySpoolAad(deliveryKey: Buffer): string {
  return `calendar-reply-spool:v1:${deliveryKey.toString('hex')}`
}

const envelope = z.object({
  envelopeTo: z.string().min(1).max(254),
  bodyBase64: z.base64(),
})

/** An unreadable row has a permanent redacted failure, including after key rotation. */
export function readCalendarReplySpoolPayload(
  key: Buffer,
  deliveryKey: Buffer,
  payload: Buffer,
): { envelopeRecipient: string; raw: Buffer } | undefined {
  try {
    const { envelopeTo, bodyBase64 } = envelope.parse(
      JSON.parse(decryptCredential(key, calendarReplySpoolAad(deliveryKey), payload)),
    )
    return { envelopeRecipient: envelopeTo, raw: Buffer.from(bodyBase64, 'base64') }
  } catch {
    return undefined
  }
}
