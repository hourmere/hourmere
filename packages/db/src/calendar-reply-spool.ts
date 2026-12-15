import { sql } from 'kysely'
import type { CalendarReplyResult } from './calendar-replies.ts'
import type { Db } from './index.ts'

type ProcessingOutcome =
  | Exclude<CalendarReplyResult, 'issuance_pending'>
  | 'unauthenticated'
  | 'invalid_mime'
  | 'invalid_itip'
  | 'method_mismatch'
  | 'uid_mismatch'

type CalendarReplySpoolResult =
  | { outcome: ProcessingOutcome }
  | { outcome: 'failed'; reason: 'retry_exhausted' | 'unreadable_payload' }

export interface CalendarReplySpoolClaim {
  deliveryKey: Buffer
  receivedAt: Date
  attemptCount: number
}

const MAX_ATTEMPTS = 5
const FIRST_RETRY_MS = 60_000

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
    INSERT INTO calendar_reply_spool
      (delivery_key, received_at, expires_at, outcome, encrypted_payload, next_attempt_at)
    VALUES (${deliveryKey}, ${receivedAt}, ${receivedAt}::timestamptz + interval '24 hours',
      ${outcome}, ${encryptedPayload}, ${encryptedPayload === null ? null : receivedAt})
    ON CONFLICT (delivery_key) DO UPDATE SET
      received_at = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.received_at ELSE calendar_reply_spool.received_at END,
      expires_at = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.expires_at ELSE calendar_reply_spool.expires_at END,
      outcome = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.outcome ELSE calendar_reply_spool.outcome END,
      encrypted_payload = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.encrypted_payload ELSE calendar_reply_spool.encrypted_payload END,
      next_attempt_at = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN excluded.next_attempt_at ELSE calendar_reply_spool.next_attempt_at END,
      attempt_count = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN 0 ELSE calendar_reply_spool.attempt_count END,
      processing_outcome = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN NULL ELSE calendar_reply_spool.processing_outcome END,
      failure_reason = CASE WHEN calendar_reply_spool.expires_at <= excluded.received_at
        THEN NULL ELSE calendar_reply_spool.failure_reason END
    RETURNING outcome
  `.execute(db)
  const receipt = result.rows[0]
  if (!receipt) throw new Error('Calendar reply receipt missing after persistence')
  return receipt.outcome
}

/** Reserve one due attempt durably, so a lost connection or crashed worker consumes its budget. */
export function claimCalendarReplySpool(
  db: Db,
  now: Date,
): Promise<CalendarReplySpoolClaim | null | undefined> {
  return db.transaction().execute(async (trx) => {
    await sql`SET LOCAL lock_timeout = '2s'; SET LOCAL transaction_timeout = '10s'`.execute(trx)
    const due = await trx
      .selectFrom('calendar_reply_spool')
      .select([
        'delivery_key as deliveryKey',
        'received_at as receivedAt',
        'attempt_count as attemptCount',
      ])
      .where('next_attempt_at', '<=', now)
      .where('expires_at', '>', now)
      .orderBy('next_attempt_at')
      .orderBy('delivery_key')
      .limit(1)
      .forUpdate()
      .skipLocked()
      .executeTakeFirst()
    if (!due) return undefined
    if (due.attemptCount === MAX_ATTEMPTS) {
      // The last worker lost its claim before it could finish or record failure.
      await finishCalendarReplySpool(trx, due, { outcome: 'failed', reason: 'retry_exhausted' })
      return null
    }
    const delay = FIRST_RETRY_MS * 2 ** Math.min(due.attemptCount, MAX_ATTEMPTS - 2)
    const attemptCount = due.attemptCount + 1
    await trx
      .updateTable('calendar_reply_spool')
      .where('delivery_key', '=', due.deliveryKey)
      .set({ attempt_count: attemptCount, next_attempt_at: new Date(now.getTime() + delay) })
      .executeTakeFirstOrThrow()
    return { ...due, attemptCount }
  })
}

/** Hold the receipt lock until dedupe, the RSVP write and terminal erasure commit together. */
export function lockCalendarReplySpool(db: Db, claim: CalendarReplySpoolClaim, now: Date) {
  return db
    .selectFrom('calendar_reply_spool')
    .select('encrypted_payload')
    .where('delivery_key', '=', claim.deliveryKey)
    .where('received_at', '=', claim.receivedAt)
    .where('attempt_count', '=', claim.attemptCount)
    .where('expires_at', '>', now)
    .where('next_attempt_at', 'is not', null)
    .forUpdate()
    .executeTakeFirst()
}

export async function finishCalendarReplySpool(
  db: Db,
  claim: CalendarReplySpoolClaim,
  result: CalendarReplySpoolResult,
): Promise<void> {
  await db
    .updateTable('calendar_reply_spool')
    .where('delivery_key', '=', claim.deliveryKey)
    .where('received_at', '=', claim.receivedAt)
    .where('attempt_count', '=', claim.attemptCount)
    .where('next_attempt_at', 'is not', null)
    .set({
      processing_outcome: result.outcome,
      failure_reason: 'reason' in result ? result.reason : null,
      encrypted_payload: null,
      next_attempt_at: null,
    })
    .executeTakeFirstOrThrow()
}

export async function failCalendarReplySpoolAttempt(
  db: Db,
  claim: CalendarReplySpoolClaim,
): Promise<void> {
  if (claim.attemptCount === MAX_ATTEMPTS) {
    await db.transaction().execute(async (trx) => {
      // On contention, leave the claim for the next sweep instead of blocking this worker.
      await sql`SET LOCAL lock_timeout = '2s'; SET LOCAL transaction_timeout = '10s'`.execute(trx)
      await finishCalendarReplySpool(trx, claim, { outcome: 'failed', reason: 'retry_exhausted' })
    })
  }
}
