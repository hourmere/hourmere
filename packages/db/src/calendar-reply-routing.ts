import { createHash } from 'node:crypto'
import { sql } from 'kysely'
import type { Db } from './index.ts'

const DEDUPE_TTL_MS = 24 * 60 * 60 * 1000
export const CALENDAR_REPLY_DEDUPE_PURGE_BATCH = 500

export function isCalendarReplyDigest(digest: string): boolean {
  return digest.length === 64 && !/[^0-9a-f]/.test(digest)
}

/** Values for inserting a new root in the booking creation transaction. */
export function calendarReplyEligibilityAtCreation(tokenDigest?: string) {
  if (tokenDigest !== undefined && !isCalendarReplyDigest(tokenDigest)) {
    throw new Error('Invalid calendar reply token digest')
  }
  return {
    calendar_reply_eligible: tokenDigest !== undefined,
    calendar_reply_token_digest: tokenDigest ?? null,
  }
}

/** Call after verifying the instance's signed envelope recipient domain. */
export function findCalendarReplyRootByTokenDigest(db: Db, tokenDigest: string) {
  if (!isCalendarReplyDigest(tokenDigest)) return Promise.resolve(undefined)
  return db
    .selectFrom('bookings')
    .select(['id as bookingRootId', 'organization_id as organizationId'])
    .where('calendar_reply_token_digest', '=', tokenDigest)
    .where('calendar_reply_eligible', '=', true)
    .where('rescheduled_from_id', 'is', null)
    .executeTakeFirst()
}

/** Invalidate the route while retaining its digest and any pinned organizer. */
export async function revokeCalendarReplyEligibility(
  db: Db,
  { organizationId, bookingRootId }: { organizationId: string; bookingRootId: string },
): Promise<boolean> {
  const updated = await db
    .updateTable('bookings')
    .set({ calendar_reply_eligible: false })
    .where('id', '=', bookingRootId)
    .where('organization_id', '=', organizationId)
    .where('calendar_reply_eligible', '=', true)
    .where('rescheduled_from_id', 'is', null)
    .returning('id')
    .executeTakeFirst()
  return updated !== undefined
}

/** True on first receipt of these bytes for this exact signed envelope recipient. */
export async function recordCalendarReplyDedupe(
  db: Db,
  {
    bodyDigest,
    envelopeRecipient,
    receivedAt,
  }: { bodyDigest: string; envelopeRecipient: string; receivedAt: Date },
): Promise<boolean> {
  if (!isCalendarReplyDigest(bodyDigest)) throw new Error('Invalid calendar reply body digest')
  // Keep the alias out of SQL parameters and stored replay metadata.
  const recipientDigest = createHash('sha256').update(envelopeRecipient).digest('hex')
  const expiresAt = new Date(receivedAt.getTime() + DEDUPE_TTL_MS)
  const result = await db
    .insertInto('calendar_reply_dedupe')
    .values({
      body_digest: bodyDigest,
      envelope_recipient_digest: recipientDigest,
      expires_at: expiresAt,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['body_digest', 'envelope_recipient_digest'])
        .doUpdateSet({ expires_at: expiresAt })
        .where('calendar_reply_dedupe.expires_at', '<=', receivedAt),
    )
    .returning('body_digest')
    .executeTakeFirst()
  return result !== undefined
}

/** Delete up to 500 expired replay keys per sweep. */
export async function purgeExpiredCalendarReplyDedupe(db: Db, now: Date): Promise<number> {
  const result = await sql`
    WITH expired AS (
      SELECT body_digest, envelope_recipient_digest
      FROM calendar_reply_dedupe
      WHERE expires_at <= ${now}
      ORDER BY expires_at, body_digest, envelope_recipient_digest
      LIMIT ${CALENDAR_REPLY_DEDUPE_PURGE_BATCH}
      FOR UPDATE SKIP LOCKED
    )
    DELETE FROM calendar_reply_dedupe d USING expired e
    WHERE d.body_digest = e.body_digest AND d.envelope_recipient_digest = e.envelope_recipient_digest
  `.execute(db)
  return Number(result.numAffectedRows ?? 0)
}
