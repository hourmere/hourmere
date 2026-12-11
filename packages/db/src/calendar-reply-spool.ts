import { sql } from 'kysely'
import type { Db } from './index.ts'

interface CalendarReplyReceipt {
  deliveryKey: Buffer
  receivedAt: Date
  outcome: 202 | 400
  encryptedPayload: Buffer | null
}

/** Spool and return the first authenticated outcome for this delivery in the replay window. */
export async function recordCalendarReplyReceipt(
  db: Db,
  { deliveryKey, receivedAt, outcome, encryptedPayload }: CalendarReplyReceipt,
): Promise<202 | 400> {
  // RETURNING observes the winning row even for overlapping deliveries. Keep the original
  // receipt time and payload on a replay, including a payload already erased by processing.
  const result = await sql<{ outcome: 202 | 400 }>`
    INSERT INTO calendar_reply_spool (delivery_key, received_at, expires_at, outcome, encrypted_payload)
    VALUES (${deliveryKey}, ${receivedAt}, ${receivedAt}::timestamptz + interval '24 hours',
      ${outcome}, ${encryptedPayload})
    ON CONFLICT (delivery_key) DO UPDATE SET
      received_at = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.received_at ELSE calendar_reply_spool.received_at END,
      expires_at = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.expires_at ELSE calendar_reply_spool.expires_at END,
      outcome = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.outcome ELSE calendar_reply_spool.outcome END,
      encrypted_payload = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.encrypted_payload ELSE calendar_reply_spool.encrypted_payload END
    RETURNING outcome
  `.execute(db)
  const receipt = result.rows[0]
  if (!receipt) throw new Error('Calendar reply receipt missing after persistence')
  return receipt.outcome
}
