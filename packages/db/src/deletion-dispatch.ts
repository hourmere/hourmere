import { sql } from 'kysely'
import type { Db } from './index.ts'

/**
 * Check after any lease or budget wait. A job without a durable delivery row (for
 * example an old reminder in pg-boss) must also stay dead after account recovery.
 * Scope is the booking's owner and required hosts, never an attendee address.
 * Mandatory cancellation mail and settlement have separate dispatch paths.
 */
export async function bookingDispatchBlocked(db: Db, bookingId: string) {
  const result = await sql`
    SELECT FROM bookings b WHERE b.id=${bookingId} AND (
      EXISTS (SELECT FROM deletion_barriers d WHERE
        (d.scope='organization' AND d.subject_id=b.organization_id::text)
        OR (d.scope='account' AND d.subject_id=ANY(b.required_host_user_ids::text[])))
      OR EXISTS (SELECT FROM deletion_work w
        WHERE w.kind='discarded_booking' AND w.target_id=b.id::text)
    )`.execute(db)
  return result.rows.length > 0
}
