import type { Db } from '@hourmere/db'
import { sql } from 'kysely'

/**
 * Revoke application leases, including work whose pg-boss wake was already
 * fetched. No shared schedule or unrelated team's endpoint is paused.
 */
export async function discardDeletionDispatch(
  trx: Db,
  {
    generation,
    userId,
    personalOrganizationId,
  }: {
    generation: string
    userId: string
    personalOrganizationId: string | null
  },
) {
  await sql`
    INSERT INTO deletion_work(generation,kind,target_id,completed_at)
    SELECT ${generation}::uuid,'discarded_booking',b.id::text,clock_timestamp()
    FROM bookings b WHERE b.organization_id=${personalOrganizationId}::uuid OR EXISTS (
      SELECT FROM deletion_work w WHERE w.generation=${generation}::uuid
        AND w.kind IN ('booking_cancelled','payment_reconciliation','hold_expired')
        AND w.target_id=b.id::text)
  `.execute(trx)
  const bookings = sql`SELECT target_id::uuid FROM deletion_work
    WHERE generation=${generation}::uuid AND kind='discarded_booking'`
  await sql`UPDATE workflow_runs SET state='retired',finished_at=clock_timestamp(),
    claim_token=NULL,lease_until=NULL WHERE state IN ('pending','claimed')
    AND booking_id IN (${bookings})`.execute(trx)
  await sql`UPDATE webhook_deliveries SET status='skipped',last_error='disabled'
    WHERE status='pending' AND (organization_id=${personalOrganizationId}::uuid OR booking_id IN (${bookings}))`.execute(
    trx,
  )
  await sql`UPDATE booking_scheduled_messages SET state='skipped',skip_reason='booking_unavailable',
    claim_token=NULL,lease_until=NULL WHERE state IN ('pending','processing')
    AND booking_id IN (${bookings})`.execute(trx)
  await sql`UPDATE booking_conference_notifications SET skipped_at=clock_timestamp(),
    lease_id=NULL,lease_until=NULL WHERE NOT delivered AND skipped_at IS NULL AND exhausted_at IS NULL
    AND booking_id IN (${bookings})`.execute(trx)
  await sql`UPDATE group_slot_host_messages SET state='skipped',claim_token=NULL,lease_until=NULL
    WHERE state IN ('pending','processing') AND group_slot_id IN (
      SELECT id FROM group_slots WHERE host_user_id=${userId} OR organization_id=${personalOrganizationId}::uuid
    )`.execute(trx)
  await sql`UPDATE booking_series_notifications SET outbox_state='skipped',waiting_for_earlier=false,
    lease_id=NULL,lease_until=NULL WHERE outbox_state='pending' AND series_id IN (
      SELECT o.series_id FROM booking_series_occurrences o JOIN bookings b ON b.series_occurrence_id=o.id
      WHERE b.id IN (${bookings})
    )`.execute(trx)
  // Disabling a type already retires waitlist capabilities and leases by trigger.
  // Also cover entries on previously inactive personal types.
  await sql`UPDATE waitlist_entries SET status='removed',terminal_reason='event_disabled'
    WHERE organization_id=${personalOrganizationId}::uuid AND status IN ('pending_verification','active','notified')`.execute(
    trx,
  )
  await sql`UPDATE meeting_poll_deliveries SET state='skipped',terminal_at=clock_timestamp(),
      lease_id=NULL,lease_until=NULL,capability_ciphertext=NULL,error_class='recipient_unavailable'
    WHERE state IN ('pending','processing') AND (organization_id=${personalOrganizationId}::uuid
      OR host_user_id=${userId} OR poll_id IN (
        SELECT target_id::uuid FROM deletion_work WHERE generation=${generation}::uuid AND kind='poll_disabled'
      ))`.execute(trx)
}
