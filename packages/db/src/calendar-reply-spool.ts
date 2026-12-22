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
  generation: string
}

const MAX_ATTEMPTS = 5
const FIRST_RETRY_MS = 60_000

/** Every role observes the same generation until a disabled startup revokes it. */
export function setCalendarReplyEnablement(db: Db, enabled: true): Promise<string>
export function setCalendarReplyEnablement(db: Db, enabled: boolean): Promise<string | null>
export function setCalendarReplyEnablement(db: Db, enabled: boolean): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    // FOR UPDATE also conflicts with the worker's KEY SHARE through RSVP commit.
    const current = await trx
      .selectFrom('calendar_reply_enablement')
      .select('generation')
      .where('singleton', '=', true)
      .forUpdate()
      .executeTakeFirstOrThrow()
    if (enabled === (current.generation !== null)) return current.generation
    const updated = await trx
      .updateTable('calendar_reply_enablement')
      .set({ generation: enabled ? sql<string>`gen_random_uuid()` : null })
      .where('singleton', '=', true)
      .returning('generation')
      .executeTakeFirstOrThrow()
    return updated.generation
  })
}

interface CalendarReplyReceipt {
  deliveryKey: Buffer
  receivedAt: Date
  generation: string
  onGenerationChanged?: () => void
  outcome: 202 | 400
  encryptedPayload: Buffer | null
  maxPendingRows: number
  maxPendingBytes: number
}

/** Admit once per delivery ID. Backpressure never consumes the adapter's retry key. */
export function recordCalendarReplyReceipt(
  db: Db,
  {
    deliveryKey,
    receivedAt,
    generation,
    onGenerationChanged,
    outcome,
    encryptedPayload,
    maxPendingRows,
    maxPendingBytes,
  }: CalendarReplyReceipt,
): Promise<202 | 400 | 503> {
  return db
    .transaction()
    .setIsolationLevel('read committed')
    .execute(async (trx) => {
      await sql`SET LOCAL lock_timeout = '2s'; SET LOCAL transaction_timeout = '10s'`.execute(trx)
      // Only pending work needs serialized admission. Terminal receipts can observe
      // the switch without a row lock because they can never reach a worker.
      const enablement = trx
        .selectFrom('calendar_reply_enablement')
        .select('generation')
        .where('singleton', '=', true)
      const active = await (encryptedPayload
        ? enablement.forNoKeyUpdate()
        : enablement
      ).executeTakeFirstOrThrow()
      if (active.generation === null) return 503
      if (active.generation !== generation) onGenerationChanged?.()

      const existing = trx
        .selectFrom('calendar_reply_spool')
        .select('outcome')
        .where('delivery_key', '=', deliveryKey)

      if (encryptedPayload) {
        // Use a fresh READ COMMITTED snapshot after waiting. Replays still succeed
        // at capacity. Count live claims and delayed retries, even between sweeps.
        const replay = await existing.where('expires_at', '>', receivedAt).executeTakeFirst()
        if (replay) return replay.outcome === 202 ? 202 : 400
        const usage = await trx
          .selectFrom('calendar_reply_spool')
          .select([
            sql<string>`count(*)`.as('pending'),
            sql<string>`coalesce(sum(octet_length(encrypted_payload)), 0)`.as('bytes'),
          ])
          .where('next_attempt_at', 'is not', null)
          .where('expires_at', '>', receivedAt)
          .where('delivery_key', '!=', deliveryKey)
          .executeTakeFirstOrThrow()
        if (
          Number(usage.pending) >= maxPendingRows ||
          Number(usage.bytes) + encryptedPayload.length > maxPendingBytes
        )
          return 503
      }

      const receipt = {
        received_at: receivedAt,
        expires_at: new Date(receivedAt.getTime() + 86_400_000),
        outcome,
        encrypted_payload: encryptedPayload,
        enablement_generation: encryptedPayload ? active.generation : null,
        next_attempt_at: encryptedPayload ? receivedAt : null,
        attempt_count: 0,
        processing_outcome: outcome === 202 && !encryptedPayload ? 'ineligible' : null,
        failure_reason: null,
      }
      // Either path can race a terminal insert. A live conflict is locked but
      // unchanged and omitted from RETURNING, so read the winner under that lock.
      const inserted = await trx
        .insertInto('calendar_reply_spool')
        .values({ delivery_key: deliveryKey, ...receipt })
        .onConflict((conflict) =>
          conflict
            .column('delivery_key')
            .doUpdateSet((eb) => ({
              ...receipt,
              encrypted_payload: eb.ref('excluded.encrypted_payload'),
            }))
            .where('calendar_reply_spool.expires_at', '<=', receivedAt),
        )
        .returning('outcome')
        .executeTakeFirst()
      const winner = inserted ?? (await existing.executeTakeFirstOrThrow())
      return winner.outcome === 202 ? 202 : 400
    })
}

function lockActiveGeneration(db: Db, generation: string) {
  return db
    .selectFrom('calendar_reply_enablement')
    .select('generation')
    .where('singleton', '=', true)
    .where('generation', '=', generation)
    .forKeyShare()
    .executeTakeFirst()
}

/** Reserve one due attempt durably, so a lost connection or crashed worker consumes its budget. */
export function claimCalendarReplySpool(
  db: Db,
  now: Date,
  generation: string,
): Promise<CalendarReplySpoolClaim | null | undefined> {
  return db.transaction().execute(async (trx) => {
    await sql`SET LOCAL lock_timeout = '2s'; SET LOCAL transaction_timeout = '10s'`.execute(trx)
    if (!(await lockActiveGeneration(trx, generation))) return undefined
    const due = await trx
      .selectFrom('calendar_reply_spool')
      .select([
        'delivery_key as deliveryKey',
        'received_at as receivedAt',
        'attempt_count as attemptCount',
        'enablement_generation as receiptGeneration',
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
    const claim = {
      deliveryKey: due.deliveryKey,
      receivedAt: due.receivedAt,
      attemptCount: due.attemptCount,
      generation,
    }
    if (due.receiptGeneration !== generation) {
      await finishCalendarReplySpool(trx, claim, { outcome: 'ineligible' })
      return null
    }
    if (due.attemptCount === MAX_ATTEMPTS) {
      // The last worker lost its claim before it could finish or record failure.
      await finishCalendarReplySpool(trx, claim, { outcome: 'failed', reason: 'retry_exhausted' })
      return null
    }
    const delay = FIRST_RETRY_MS * 2 ** Math.min(due.attemptCount, MAX_ATTEMPTS - 2)
    const attemptCount = due.attemptCount + 1
    await trx
      .updateTable('calendar_reply_spool')
      .where('delivery_key', '=', due.deliveryKey)
      .set({ attempt_count: attemptCount, next_attempt_at: new Date(now.getTime() + delay) })
      .executeTakeFirstOrThrow()
    return { ...claim, attemptCount }
  })
}

/** Hold the receipt lock until dedupe, the RSVP write and terminal erasure commit together. */
export async function lockCalendarReplySpool(db: Db, claim: CalendarReplySpoolClaim, now: Date) {
  // Disable can commit between reservation and processing. Fence that gap before decryption.
  if (!(await lockActiveGeneration(db, claim.generation))) return undefined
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
