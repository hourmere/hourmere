import { createHmac } from 'node:crypto'
import { sql } from 'kysely'
import { acceptHostMailProbe, recordHostMailFault } from './host-mail-health.ts'
import type { Db } from './index.ts'
import type { MailFeedbackEvent } from './mail-feedback.ts'

// The opaque reference is generated independently of the local attempt ID.
// Only this digest survives submission. No match by Message-ID or mailbox.
export function hostMailCorrelation(
  key: string,
  agentId: string,
  reference: string,
  email: string,
): Buffer {
  return createHmac('sha256', key)
    .update('hourmere/host-mail/correlation/v1\0')
    .update(JSON.stringify([agentId, reference, email.trim().toLowerCase()]))
    .digest()
}

export async function recordHostMailEvent(
  tx: Db,
  { providerEventId, type, correlation }: MailFeedbackEvent,
  inserted: boolean,
) {
  if (!inserted) {
    // A conflicting replay must never reassign a previously recorded event.
    const previous = await tx
      .selectFrom('host_mail_feedback')
      .select('correlation_hash')
      .where('provider_event_id', '=', providerEventId)
      .executeTakeFirst()
    if (previous && previous.correlation_hash?.toString('hex') !== correlation?.toString('hex')) {
      // Until settlement, an ambiguous event can no longer prove either send.
      await tx
        .updateTable('host_mail_feedback')
        .set({ correlation_hash: null })
        .where('provider_event_id', '=', providerEventId)
        .where('attempt_id', 'is', null)
        .execute()
      await recordHostMailFault(tx, 'malformed_feedback', Buffer.from(providerEventId, 'hex'))
    }
    return
  }

  if (type === 'hard_bounce' && correlation && (await acceptHostMailProbe(tx, correlation))) return
  await tx
    .insertInto('host_mail_feedback')
    .values({ provider_event_id: providerEventId, correlation_hash: correlation ?? null })
    .execute()
}

// The same instance lock serializes webhook batches and monitor passes.
// A callback may precede settlement. Until then suppression is effective but
// the pending event cannot count against a guessed tenant. Contradictions
// (rejected, known unsent or skipped) remain visible to the blind-sender alarm.
export async function reconcileHostMailFeedback(tx: Db) {
  await sql`
    WITH matched AS (
      UPDATE host_mail_feedback f SET scope_id = a.scope_id, attempt_id = a.id
      FROM host_mail_attempts a
      WHERE f.attempt_id IS NULL AND f.correlation_hash = a.correlation_hash
        AND a.outcome IN ('accepted', 'delivery_unknown')
      RETURNING f.provider_event_id, f.scope_id, f.attempt_id
    )
    INSERT INTO host_mail_journal(scope_id, event, actor, reason, evidence_id)
    SELECT m.scope_id, 'outcome', 'provider', e.event_type, m.attempt_id
    FROM matched m JOIN mail_feedback_events e USING (provider_event_id)
  `.execute(tx)
}
